import { getPool } from "./pool.js";
import { getLiveEntries, type KpiEntry } from "./kpiEntries.js";
import { getLatestTrackerUpload } from "./trackerUploads.js";
import { trackerQuarter, trackerReviewsByMonth, type TrackerData } from "../kpi/tracker.js";
import { quarterLabelToDateRange } from "../kpi/period.js";
import { scoreRole, scoreBand, BAND_POINTS, type KpiInput, type KpiScoreResult, type PayStep, type RoleScoreResult } from "../kpi/scoring.js";

// Data-access layer bridging dashboard_kpi_definitions (0002) and
// dashboard_kpi_snapshots (0003) to src/kpi/scoring.ts's pure scoring
// function. Keeps the DB queries here and the scoring MATH in scoring.ts
// (already unit-tested against the 5 known-good numbers) so this file has
// no business logic of its own to get wrong.
//
// ROLE DISPLAY NAME BUG (found live, 2026-07-03): the previous version of
// this file built each role's display name from whichever KPI DEFINITION
// ROW happened to be iterated first for that role (`def.displayLabel`) —
// but display_label is documented (migration 0002) as a per-role label
// that's supposed to be IDENTICAL across every KPI row for that role/
// display_group, not a per-KPI label. Relying on "whichever row comes
// first" made this fragile to seed-data ordering, and the frontend was
// matching against this field expecting a genuine role name — every role
// tab silently fell back to the empty state even though the API was
// returning fully correct scored data underneath.
//
// Fix: a canonical, code-owned slug -> display name map, independent of
// whatever happens to be in dashboard_kpi_definitions rows. This is the
// single source of truth for "what does this role slug display as" and
// cannot drift based on seed data ordering or content. ROLE_DISPLAY_NAMES
// also lists every role Limehouse has (including Marketing Specialist,
// which the migration seeds with ZERO KPI rows on purpose per Neo's
// comment) — getScoredRoles() below now iterates this list, not just
// "roles that happen to have a KPI definition row," so Marketing
// Specialist actually appears in the API response with an empty state
// instead of being silently absent from the array entirely (a second,
// related gap found while fixing the first one).
// SAME ROLE, DIFFERENT LABEL PER SCREEN (found live 2026-07-03, by Tron,
// while wiring the frontend against this fix): a single flat map cannot
// express what Neo's own migration 0002 comment already documented —
// "'ceo_view' rows back the CEO View tab tiles (e.g. Assistant Property
// Manager / Bookkeeping Coordinator labels); 'team_performance' rows back
// the password-gated Team Performance tab (Portfolio Assistant / Bookkeeper
// labels)... these are the same underlying role scored once." My first
// pass at this fix collapsed that distinction into one name per role slug,
// which made CEO View render a real scored card under the Team-Performance
// label PLUS a separate always-empty phantom card under the CEO-specific
// label the frontend was actually expecting.
//
// Confirmed against real captured vendor data (coordinator cross-check):
// only portfolio_assistant and bookkeeper actually differ between screens.
// portfolio_manager is "Portfolio Manager" / "PM" on BOTH screens (no
// override needed). CEO_VIEW_ROLE_DISPLAY_NAME_OVERRIDES holds ONLY the
// roles that differ — roleDisplayName() falls back to the base
// ROLE_DISPLAY_NAMES entry when no override exists for the requested
// display group, so adding a role here later never requires touching the
// base map.
const ROLE_DISPLAY_NAMES: Record<string, string> = {
  portfolio_manager: "Portfolio Manager",
  portfolio_assistant: "Portfolio Coordinator",
  bookkeeper: "Bookkeeping Coordinator",
  leasing_specialist: "Portfolio Associate",
  marketing_specialist: "Marketing Specialist",
  administrative_assistant: "Portfolio Support Specialist",
  business_development_manager: "Business Development Manager",
};

const CEO_VIEW_ROLE_DISPLAY_NAME_OVERRIDES: Record<string, string> = {
};

// CEO View only ever had PM / APM / BC role-category rollups per the
// original spec (Oracle) — Leasing Specialist, Marketing Specialist, and
// Administrative Assistant do NOT appear on CEO View at all, on the real
// vendor site or here. CEO_VIEW_ROLES is the allowlist getScoredRoles()
// uses to seed roles for displayGroup='ceo_view' instead of
// allKnownRoles() (which is still correct and used as-is for
// 'team_performance', where all 6 roles genuinely appear).
const CEO_VIEW_ROLES: string[] = ["portfolio_manager", "portfolio_assistant", "bookkeeper"];

// Exported so a test can assert on the mapping directly, and so a caller
// building UI elsewhere (e.g. a role picker) doesn't need its own copy.
// displayGroup defaults to 'team_performance' (the base name) since most
// callers outside getScoredRoles() don't have a screen-specific reason to
// ask for the CEO View variant.
export function roleDisplayName(role: string, displayGroup: "ceo_view" | "team_performance" = "team_performance"): string {
  if (displayGroup === "ceo_view" && role in CEO_VIEW_ROLE_DISPLAY_NAME_OVERRIDES) {
    return CEO_VIEW_ROLE_DISPLAY_NAME_OVERRIDES[role];
  }
  return ROLE_DISPLAY_NAMES[role] ?? role; // unknown role slug: fall back to the raw slug rather than throwing
}

// Which role slugs should appear at all for a given display group.
// 'team_performance' genuinely has all 6 roles; 'ceo_view' only has the 3
// role-category rollups (PM/APM/BC) per the original spec.
export function knownRolesForDisplayGroup(displayGroup: "ceo_view" | "team_performance"): string[] {
  return displayGroup === "ceo_view" ? CEO_VIEW_ROLES : Object.keys(ROLE_DISPLAY_NAMES);
}

// Kept for any existing caller that genuinely wants "every role Limehouse
// has" regardless of screen (e.g. an admin-only role picker) — NOT used by
// getScoredRoles() anymore, which now calls knownRolesForDisplayGroup()
// above so CEO View doesn't seed roles it should never show.
export function allKnownRoles(): string[] {
  return Object.keys(ROLE_DISPLAY_NAMES);
}

export interface KpiDefinitionRow {
  id: number;
  role: string;
  kpiName: string;
  displayGroup: "ceo_view" | "team_performance";
  // The per-KPI label this KPI's own row carries (e.g. "Portfolio Occupancy
  // Rate", "Reconciliation Accuracy") — honestly named as what it actually
  // is now, since the old `displayLabel` name invited exactly the "this
  // must be the role's name" misuse that caused the bug above. Not
  // currently consumed by getScoredRoles() (roleDisplayName() above is the
  // real source for a role's display name), kept here in case a future
  // caller genuinely needs "this specific KPI's own label."
  kpiDisplayLabel: string;
  targetValue: number;
  targetOperator: ">=" | "<=";
  unit: string;
  higherIsBetter: boolean;
  // WIDENED 2026-07-27, per Jason directly, from a single value to a list —
  // Leasing Response Time's real vendor screenshot shows BOTH an RE and an
  // LS badge, since that KPI genuinely draws from both systems. Every other
  // KPI still carries exactly one element.
  sourceSystem: string[];
  maxBonusUsd: number;
  sortOrder: number;
  definition: string | null;
  bonusUsd: number | null;
  paySteps: PayStep[] | null;
  entryMode: "pulled" | "monthly";
}

// Only the definitions in force for that quarter ('YYYY-Qn' sorts correctly as
// text), so changing a role's KPIs never rescores an earlier quarter.
export async function getKpiDefinitions(displayGroup: "ceo_view" | "team_performance", period: string): Promise<KpiDefinitionRow[]> {
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT id, role, kpi_name, display_group, display_label, target_value, target_operator,
            unit, higher_is_better, source_system, max_bonus_usd, sort_order,
            definition, bonus_usd, pay_steps, entry_mode
     FROM dashboard_kpi_definitions
     WHERE display_group = $1 AND is_active = true
       AND effective_from <= $2 AND (effective_to IS NULL OR effective_to >= $2)
     ORDER BY role, sort_order`,
    [displayGroup, period]
  );
  return rows.map((r) => ({
    id: r.id,
    role: r.role,
    kpiName: r.kpi_name,
    displayGroup: r.display_group,
    kpiDisplayLabel: r.display_label,
    targetValue: Number(r.target_value),
    targetOperator: r.target_operator,
    unit: r.unit,
    higherIsBetter: r.higher_is_better,
    sourceSystem: r.source_system,
    maxBonusUsd: Number(r.max_bonus_usd),
    sortOrder: r.sort_order,
    definition: r.definition ?? null,
    bonusUsd: r.bonus_usd === null || r.bonus_usd === undefined ? null : Number(r.bonus_usd),
    paySteps: r.pay_steps ?? null,
    entryMode: r.entry_mode ?? "pulled",
  }));
}

export interface KpiSnapshotRow {
  kpiDefinitionId: number;
  hasData: boolean;
  actualValue: number | null;
}

export async function getKpiSnapshots(period: string, displayGroup: "ceo_view" | "team_performance"): Promise<KpiSnapshotRow[]> {
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT s.kpi_definition_id, s.has_data, s.actual_value
     FROM dashboard_kpi_snapshots s
     JOIN dashboard_kpi_definitions d ON d.id = s.kpi_definition_id
     WHERE s.period = $1 AND d.display_group = $2`,
    [period, displayGroup]
  );
  return rows.map((r) => ({
    // kpi_definition_id is a `bigint` column (see migration 0003), so the
    // `pg` driver returns it as a STRING, not a number. getScoredRoles() in
    // this file builds a Map keyed by this value and looks entries up with
    // def.id (a plain number, from the `integer` id column on
    // dashboard_kpi_definitions) — without this Number() coercion, the
    // string/number mismatch means that Map lookup never matches, so every
    // KPI silently reports hasData:false even when real snapshot data
    // exists in the database. Found and fixed 2026-07-03 while verifying
    // the Team Performance / CEO View screens against seeded data — every
    // KPI showed "No data" despite correct rows in dashboard_kpi_snapshots
    // until this fix was applied.
    kpiDefinitionId: Number(r.kpi_definition_id),
    hasData: r.has_data,
    actualValue: r.actual_value === null ? null : Number(r.actual_value),
  }));
}

// Everything the screen needs beyond the score itself.
export interface ScoredKpi extends KpiScoreResult {
  definition: string | null;
  paySteps: PayStep[] | null;
  entryMode: "pulled" | "monthly";
  pulledValue: number | null;
  override: KpiEntry | null;
  monthlyEntries: KpiEntry[];
  // Set when the number comes from the uploaded tracker spreadsheet.
  sheet: SheetFigure | null;
}

export interface SheetFigure {
  value: number;
  months: Array<{ month: string; value: number }>; // Google reviews only
  comebackDoors: number; // New Doors only
  uploadedAt: string;
}

// What the latest upload says about one KPI for a quarter. Only the Business
// Development Manager's sheet tabs speak for doors, comebacks and upgrades;
// reviews are listed per role. Null means the sheet doesn't cover it.
export function sheetFigure(
  def: { role: string; kpiName: string; entryMode: "pulled" | "monthly" },
  upload: { data: TrackerData; uploadedAt: string } | null,
  period: string
): SheetFigure | null {
  if (!upload) return null;
  const { from, to } = quarterLabelToDateRange(period);
  const base = { months: [], comebackDoors: 0, uploadedAt: upload.uploadedAt };

  if (def.entryMode === "monthly") {
    if (def.kpiName !== "Google Reviews Generated") return null;
    const byMonth = trackerReviewsByMonth(upload.data, roleDisplayName(def.role), from, to);
    const uploadedMonth = new Date(upload.uploadedAt).toISOString().slice(0, 7);
    for (let month = Number(from.slice(5, 7)); month <= Number(to.slice(5, 7)); month += 1) {
      const key = `${from.slice(0, 4)}-${String(month).padStart(2, "0")}`;
      if (key < uploadedMonth && !byMonth.has(key)) byMonth.set(key, 0);
    }
    const months = [...byMonth]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, value]) => ({ month, value }));
    return months.length === 0 ? null : { ...base, months, value: months.reduce((sum, m) => sum + m.value, 0) };
  }

  if (def.role !== "business_development_manager") return null;
  const quarter = trackerQuarter(upload.data, from, to);
  if (!quarter) return null;
  if (def.kpiName === "New Doors Signed") return { ...base, value: quarter.doors, comebackDoors: quarter.comebackDoors };
  if (def.kpiName === "Comebacks") return { ...base, value: quarter.comebacks };
  if (def.kpiName === "Plan-to-Plus Conversions") return { ...base, value: quarter.conversions };
  return null;
}

export interface RoleScoreWithLabel extends RoleScoreResult {
  kpis: ScoredKpi[];
  // The role's genuine human-readable name FOR THIS SPECIFIC SCREEN (e.g.
  // "Portfolio Assistant" under team_performance, "Assistant Property
  // Manager" under ceo_view for the same underlying role) — NOT from any
  // KPI row's own label. This is the field the frontend should match its
  // role tabs against. `role` (inherited from RoleScoreResult) remains the
  // stable machine slug, unchanged and identical across both screens —
  // it was never the broken part, only the display name was.
  roleDisplayName: string;
}

// Joins definitions + snapshots for one period and runs each role through
// the tested scoring engine. HARD-FILTERS the result to
// knownRolesForDisplayGroup(displayGroup) — team_performance genuinely has
// all 6 roles (so Marketing Specialist, seeded with ZERO KPI rows on
// purpose per Neo's migration 0002 comment, still shows up with an empty
// state instead of being silently missing); ceo_view only has the 3
// PM/APM/BC role-category rollups per the original spec, so Leasing
// Specialist / Marketing Specialist / Administrative Assistant must NEVER
// appear there, no matter what's in the database.
//
// BUG FIX (TARS finding, confirmed independently before patching, 2026-07-
// 03): an earlier version of this function used the allowlist only to
// PRE-SEED empty buckets, then let the definitions loop below silently
// create a new bucket for ANY role slug it encountered in the query
// results — allowlisted or not — which flowed straight into the returned
// array. TARS reproduced this live: inserting dashboard_kpi_definitions
// rows with display_group='ceo_view' for leasing_specialist and
// administrative_assistant made /api/ceo-view/roles return 5 roles instead
// of 3, with two fully real-looking phantom cards (dollar totals, score
// bands, everything) for roles that never appear on the real vendor site's
// CEO View. The old code's own comment defended this as intentional
// ("never hides a role that genuinely has real data") — but that directly
// contradicted this same file's documented spec two paragraphs above it,
// which is exactly backwards: getKpiDefinitions(displayGroup) only filters
// by the display_group COLUMN in SQL, not by role, so a stray/mis-tagged
// DB row was never actually prevented from reaching this function in the
// first place. The allowlist has to be enforced as a HARD FILTER on the
// output, not just used for seeding — a bad row in dashboard_kpi_definitions
// must never be able to put a phantom role card in front of Jason.
export async function getScoredRoles(
  period: string,
  displayGroup: "ceo_view" | "team_performance"
): Promise<RoleScoreWithLabel[]> {
  const allowedRoles = new Set(knownRolesForDisplayGroup(displayGroup));

  const definitions = await getKpiDefinitions(displayGroup, period);
  const snapshots = await getKpiSnapshots(period, displayGroup);
  const entries = await getLiveEntries(period);
  // The tracker spreadsheet holds BDM figures and every role's Google reviews.
  const usesTracker = definitions.some((d) => d.role === "business_development_manager" || d.kpiName === "Google Reviews Generated");
  const upload = usesTracker ? await getLatestTrackerUpload() : null;
  const snapshotByDefId = new Map(snapshots.map((s) => [s.kpiDefinitionId, s]));

  type Extra = Pick<ScoredKpi, "definition" | "paySteps" | "entryMode" | "pulledValue" | "override" | "monthlyEntries" | "sheet">;
  const byRole = new Map<string, { maxBonusUsd: number; kpis: KpiInput[]; extras: Extra[] }>();
  for (const role of allowedRoles) {
    byRole.set(role, { maxBonusUsd: 0, kpis: [], extras: [] });
  }

  for (const def of definitions) {
    // Hard filter: a KPI definition row for a role slug OUTSIDE this
    // displayGroup's allowlist (stray/mis-tagged DB row, or a role added to
    // the DB before the allowlist is updated) is skipped entirely — it
    // must never create a new bucket, and must never reach the returned
    // array. This is the fix: the allowlist now governs BOTH what gets
    // pre-seeded AND what's allowed to exist in byRole at all.
    if (!allowedRoles.has(def.role)) continue;

    const bucket = byRole.get(def.role)!; // guaranteed present: allowedRoles was used to pre-seed byRole above
    // max_bonus_usd is defined per KPI row in the schema but represents the
    // ROLE's total bonus pool — every row for a role carries the same
    // value, so taking the max seen is safe and doesn't double-count.
    bucket.maxBonusUsd = Math.max(bucket.maxBonusUsd, def.maxBonusUsd);
    const snapshot = snapshotByDefId.get(def.id);
    const sheet = sheetFigure(def, upload, period);
    const resolved = resolveKpiValue(def, snapshot?.hasData ? snapshot.actualValue : null, entries, sheet);
    bucket.extras.push({
      definition: def.definition,
      paySteps: def.paySteps,
      entryMode: def.entryMode,
      pulledValue: resolved.pulledValue,
      override: resolved.override,
      monthlyEntries: resolved.monthlyEntries,
      sheet,
    });
    bucket.kpis.push({
      kpiName: def.kpiName,
      hasData: resolved.value !== null,
      actualValue: resolved.value,
      bonusUsd: def.bonusUsd,
      paySteps: def.paySteps,
      targetValue: def.targetValue,
      higherIsBetter: def.higherIsBetter,
      targetOperator: def.targetOperator,
      unit: def.unit,
      sourceSystem: def.sourceSystem,
    });
  }

  return [...byRole.entries()].map(([role, { maxBonusUsd, kpis, extras }]) => {
    const scored = scoreRole(role, maxBonusUsd, kpis);
    return {
      roleDisplayName: roleDisplayName(role, displayGroup),
      ...scored,
      kpis: scored.kpis.map((kpi, i) => ({ ...kpi, ...extras[i] })),
    };
  });
}

// What a KPI is worth this quarter. Highest first: a figure typed on the
// dashboard, then the uploaded tracker spreadsheet, then the pulled number.
//   - A monthly KPI is the total of its months; a typed month replaces the
//     spreadsheet's figure for that month.
//   - A typed comeback entry's doors replace the spreadsheet's comeback doors
//     when working out New Doors.
export function resolveKpiValue(
  def: { role: string; kpiName: string; entryMode: "pulled" | "monthly" },
  snapshotValue: number | null,
  entries: KpiEntry[],
  sheet: SheetFigure | null = null
): { value: number | null; pulledValue: number | null; override: KpiEntry | null; monthlyEntries: KpiEntry[] } {
  const mine = entries.filter((e) => e.role === def.role && e.kpiName === def.kpiName);

  if (def.entryMode === "monthly") {
    const monthlyEntries = mine.filter((e) => e.month !== null);
    const byMonth = new Map<string, number>(sheet?.months.map((m) => [m.month, m.value]));
    for (const e of monthlyEntries) byMonth.set(e.month!, e.value);
    const value = byMonth.size > 0 ? [...byMonth.values()].reduce((sum, v) => sum + v, 0) : null;
    return { value, pulledValue: null, override: null, monthlyEntries };
  }

  let pulledValue = snapshotValue;
  let sheetValue = sheet?.value ?? null;
  if (def.kpiName === "New Doors Signed") {
    const typed = entries.find((e) => e.role === def.role && e.kpiName === "Comebacks" && e.month === null);
    if (typed) {
      if (pulledValue !== null) pulledValue = Math.max(0, pulledValue - typed.doorsRemoved);
      if (sheet) sheetValue = Math.max(0, sheet.value + sheet.comebackDoors - typed.doorsRemoved);
    }
  }
  const override = mine.find((e) => e.month === null) ?? null;
  return { value: override ? override.value : sheetValue ?? pulledValue, pulledValue, override, monthlyEntries: [] };
}

// Every KPI definition row (both display_group variants, e.g. Portfolio
// Manager's team_performance AND ceo_view rows) for a given role+kpi_name —
// used by the sync job below to find every definition_id a freshly-
// computed real value needs to be written to, without the sync job having
// to know about the ceo_view/team_performance split itself.
// Only rows in force for that quarter, so a refresh never writes a new
// definition's number into an old quarter or the reverse.
export async function getKpiDefinitionIdsByName(role: string, kpiName: string, period: string): Promise<number[]> {
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT id FROM dashboard_kpi_definitions WHERE role = $1 AND kpi_name = $2 AND is_active = true
       AND effective_from <= $3 AND (effective_to IS NULL OR effective_to >= $3)`,
    [role, kpiName, period]
  );
  return rows.map((r) => Number(r.id));
}

export interface KpiSnapshotUpsertInput {
  kpiDefinitionId: number;
  period: string;
  periodStart: string;
  periodEnd: string;
  hasData: boolean;
  actualValue: number | null;
  targetValue: number;
  higherIsBetter: boolean;
  sourceSystem: string;
}

// Real per-KPI value for a period, one row per (kpi_definition_id, period)
// — matches the unique constraint in migration 0003. `score` is computed
// here via the same scoreBand()/BAND_POINTS scoring.ts uses (required NOT
// NULL by the schema's CHECK constraint whenever has_data=true) — but this
// is a stored, point-in-time record only; getScoredRoles() at read time
// recomputes score/payout fresh from actual_value+target_value rather than
// trusting this column, so this value is for audit/history, not the live
// read path. payout_usd is deliberately left NULL here (per-KPI payout
// depends on the ROLE's total KPI count for perKpiMax, which this
// single-KPI function doesn't have — the schema's own CHECK constraint
// only requires payout_usd when has_data=false, confirming it's allowed to
// be computed elsewhere/later, not required at write time here).
export async function upsertKpiSnapshot(input: KpiSnapshotUpsertInput): Promise<void> {
  const pool = getPool();
  if (!input.hasData) {
    await pool.query(
      `INSERT INTO dashboard_kpi_snapshots (kpi_definition_id, period, period_start, period_end, has_data, actual_value, target_value, score, payout_usd, source_system, computed_at)
       VALUES ($1, $2, $3, $4, false, NULL, NULL, NULL, NULL, $5, now())
       ON CONFLICT (kpi_definition_id, period) DO UPDATE SET
         has_data = false, actual_value = NULL, target_value = NULL, score = NULL, payout_usd = NULL, source_system = $5, computed_at = now()`,
      [input.kpiDefinitionId, input.period, input.periodStart, input.periodEnd, input.sourceSystem]
    );
    return;
  }
  const band = scoreBand(input.actualValue!, input.targetValue, input.higherIsBetter);
  const scorePoints = BAND_POINTS[band];
  await pool.query(
    `INSERT INTO dashboard_kpi_snapshots (kpi_definition_id, period, period_start, period_end, has_data, actual_value, target_value, score, source_system, computed_at)
     VALUES ($1, $2, $3, $4, true, $5, $6, $7, $8, now())
     ON CONFLICT (kpi_definition_id, period) DO UPDATE SET
       has_data = true, actual_value = $5, target_value = $6, score = $7, source_system = $8, computed_at = now()`,
    [input.kpiDefinitionId, input.period, input.periodStart, input.periodEnd, input.actualValue, input.targetValue, scorePoints, input.sourceSystem]
  );
}
