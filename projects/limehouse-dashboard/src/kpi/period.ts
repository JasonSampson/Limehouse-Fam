// Resolves the dashboard's period selector ("this_month" | "last_month" |
// "this_quarter" | "last_quarter" | "this_year" | "last_year") into a
// concrete date range. This is ONLY used by tiles classified "flow" (Oracle's
// spec — changes with the period selector). Tiles classified "structural"
// (e.g. total units, vacant units) must NEVER call this function or take a
// period param at all — they are always as-of-today regardless of what the
// user has selected, which is why summarizeOccupancy/summarizeLeaseMix in
// src/kpi/occupancy.ts intentionally have no period argument.
//
// EXCEPTION, 2026-07-30, per Jason directly: the Occupancy TILE itself
// (distinct from Total Units/Vacant, which read the same underlying route
// but stay structural) now also resolves a period for a historical
// selection, via summarizeMonthlyOccupancy — see
// /api/dashboard/occupancy's own comment in dashboardRoutes.ts.
import { z } from "zod";

export type PeriodKey = "this_month" | "last_month" | "this_quarter" | "last_quarter" | "this_year" | "last_year";

// CONSOLIDATED 2026-07-30, per Judge's code-quality review: this exact
// 6-value enum was redefined identically in 4 separate route files
// (dashboardRoutes.ts, rentEngineRoutes.ts, ceoViewRoutes.ts,
// teamPerformanceRoutes.ts) — if the list of valid periods ever needs to
// change, nothing enforced all 4 copies staying in sync. Each route still
// applies its own `.default(...)` locally (dashboard/rentEngine default
// to "this_month"; ceoView/teamPerformance default to "this_quarter" —
// a real, intentional difference, not something to force into one shared
// default).
export const periodEnumSchema = z.enum(["this_month", "last_month", "this_quarter", "last_quarter", "this_year", "last_year"]);

export interface DateRange {
  from: string; // "YYYY-MM-DD"
  to: string; // "YYYY-MM-DD", inclusive
}

export function resolvePeriod(period: PeriodKey, now: Date = new Date()): DateRange {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth(); // 0-indexed
  const today = toDateString(now);

  switch (period) {
    case "this_month":
      return clampEnd(monthRange(year, month), today);
    case "last_month":
      return monthRange(year, month - 1);
    case "this_quarter":
      return clampEnd(quarterRange(year, quarterOf(month)), today);
    case "last_quarter": {
      const q = quarterOf(month);
      return q === 0 ? quarterRange(year - 1, 3) : quarterRange(year, (q - 1) as 0 | 1 | 2 | 3);
    }
    case "this_year":
      return clampEnd({ from: `${year}-01-01`, to: `${year}-12-31` }, today);
    case "last_year":
      return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` };
    default: {
      const _exhaustive: never = period;
      throw new Error(`Unknown period: ${_exhaustive}`);
    }
  }
}

// CONSOLIDATED 2026-07-30, per Judge's code-quality review: this exact
// 4-line wrapper (parse a period query param via periodEnumSchema, fall
// back to a default on anything invalid/missing, resolve to a concrete
// {from,to} ISO-datetime range) was duplicated identically in
// dashboardRoutes.ts and rentEngineRoutes.ts — both default to
// "this_month", which is this function's own default too.
export function resolveDateRangeFromQuery(periodRaw: unknown, defaultPeriod: PeriodKey = "this_month"): { from: string; to: string } {
  const parsed = periodEnumSchema.safeParse(periodRaw);
  const period: PeriodKey = parsed.success ? parsed.data : defaultPeriod;
  const range = resolvePeriod(period);
  return { from: `${range.from}T00:00:00Z`, to: `${range.to}T23:59:59Z` };
}

// FIXED 2026-07-05: "this_month"/"this_quarter"/"this_year" used to resolve
// to the full natural calendar period even when that period extends past
// today — e.g. requesting "this_quarter" on 2026-07-05 returned Jul 1-Sep
// 30, two months in the future. Confirmed live against the vendor site,
// which caps all three "current period" options at today's date (e.g.
// "THIS QUARTER · JUL 1 - JUL 5, 2026"). A range reaching into the future
// isn't just a cosmetic label problem — Buildium already has real
// future-dated records (e.g. a lease with a start date next week), so an
// un-clamped range can wrongly include things that haven't happened yet.
// "last_*" periods are already fully in the past and are intentionally
// left untouched.
function clampEnd(range: DateRange, today: string): DateRange {
  return range.to > today ? { from: range.from, to: today } : range;
}

function quarterOf(monthIndex: number): 0 | 1 | 2 | 3 {
  return Math.floor(monthIndex / 3) as 0 | 1 | 2 | 3;
}

function monthRange(year: number, monthIndex: number): DateRange {
  // Normalize monthIndex outside 0-11 (e.g. -1 for "last month" in
  // January) via Date's own rollover behavior.
  const first = new Date(Date.UTC(year, monthIndex, 1));
  const last = new Date(Date.UTC(year, monthIndex + 1, 0)); // day 0 of next month = last day of this month
  return { from: toDateString(first), to: toDateString(last) };
}

function quarterRange(year: number, quarter: 0 | 1 | 2 | 3): DateRange {
  const startMonth = quarter * 3;
  const first = new Date(Date.UTC(year, startMonth, 1));
  const last = new Date(Date.UTC(year, startMonth + 3, 0));
  return { from: toDateString(first), to: toDateString(last) };
}

function toDateString(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// Also converts a period key into the 'YYYY-Qn' label format used by
// dashboard_kpi_snapshots.period (Neo's migration 0003 comment: "e.g.
// '2026-Q2'").
export function periodToSnapshotLabel(period: PeriodKey, now: Date = new Date()): string {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const q = quarterOf(month);

  if (period === "this_quarter") return `${year}-Q${q + 1}`;
  if (period === "last_quarter") {
    return q === 0 ? `${year - 1}-Q4` : `${year}-Q${q}`;
  }
  // this_month/last_month/this_year/last_year don't map to a quarter label
  // cleanly — KPI snapshots are inherently quarterly (per Neo's schema), so
  // callers requesting Team Performance data for a non-quarter period
  // should resolve to the CONTAINING quarter's label instead.
  return `${year}-Q${q + 1}`;
}

// ADDED 2026-07-19, per Jason directly, for the Team Performance tab's own
// Q1-Q4 quarter tabs (independent of the shared this_month/this_quarter/etc.
// dropdown) — turns a snapshot label like "2026-Q3" back into a real date
// range, reusing the same quarterRange() this file's own resolvePeriod()
// already relies on for "this_quarter"/"last_quarter" so both paths stay
// consistent.
export function quarterLabelToDateRange(label: string): DateRange {
  const match = /^(\d{4})-Q([1-4])$/.exec(label);
  if (!match) throw new Error(`Invalid quarter label: ${label}`);
  const year = Number(match[1]);
  const quarter = (Number(match[2]) - 1) as 0 | 1 | 2 | 3;
  return quarterRange(year, quarter);
}

// How long after a quarter ends it keeps being recounted, so a signing or fee
// entered late (or on the last evening) still lands in the right quarter.
const CLOSING_DAYS = 14;

// The quarters a refresh should compute now: the current one, plus the one
// just ended while it is still closing.
export function quartersToRefresh(now: Date = new Date()): Array<{ period: string; from: string; to: string; asOf: string }> {
  const today = toDateString(now);
  const current = periodToSnapshotLabel("this_quarter", now);
  const quarters = [{ period: current, ...quarterLabelToDateRange(current), asOf: today }];
  const previous = periodToSnapshotLabel("last_quarter", now);
  const range = quarterLabelToDateRange(previous);
  const daysSince = (Date.parse(today) - Date.parse(range.to)) / 86_400_000;
  if (daysSince <= CLOSING_DAYS) quarters.push({ period: previous, ...range, asOf: range.to });
  return quarters;
}
