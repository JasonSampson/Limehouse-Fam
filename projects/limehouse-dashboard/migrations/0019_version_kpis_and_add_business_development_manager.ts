import type { MigrationBuilder } from "node-pg-migrate";

// New job roles and KPIs start 2027-Q1 for every role.
//
// Before this, getScoredRoles() applied today's definitions to EVERY quarter,
// so editing a definition silently rescored the past. Each definition now
// carries the quarters it applies to: every existing row is closed at
// 2026-Q4 (kept, never deleted) and new rows start at 2027-Q1. Roles without
// new rows show their empty state until their job description is added.
//
// Also adds the Business Development Manager. Unlike earlier roles, each KPI
// has its OWN bonus amount (bonus_usd), and some pay in fixed steps
// (pay_steps: [{"at": <value>, "usd": <payout>}]) rather than the
// percent-of-target bands.
//
// Every change here is additive or widening, so code deployed before this
// migration keeps working against the migrated table.

const BDM_ROLE = "business_development_manager";
// The quarterly bonus is on four of the six KPIs, per the compensation plan;
// Lead Response Time and Pipeline Accuracy are shown but pay nothing.

interface Row {
  kpiName: string;
  target: number;
  operator: ">=" | "<=";
  unit: "count" | "hours" | "percent";
  source: string[];
  bonus: number;
  steps: Array<{ at: number; usd: number }> | null;
  entryMode: "pulled" | "monthly";
  definition: string;
}

// Targets are quarter totals: the job description states monthly targets and
// the compensation plan judges them on the quarter.
const BDM_ROWS: Row[] = [
  {
    kpiName: "New Doors Signed",
    target: 30,
    operator: ">=",
    unit: "count",
    source: ["lead_simple"],
    bonus: 250,
    steps: [{ at: 12, usd: 100 }, { at: 21, usd: 175 }, { at: 30, usd: 250 }],
    entryMode: "pulled",
    definition:
      "Doors brought under a signed management agreement (10 per month). Multi-family credit: 2-4 units count as 2 doors, 5-9 as 4, 10 or more as 6. Doors lost to comebacks are taken off.",
  },
  {
    kpiName: "Comebacks",
    target: 0,
    operator: "<=",
    unit: "count",
    source: ["buildium"],
    bonus: 250,
    steps: [{ at: 0, usd: 250 }],
    entryMode: "pulled",
    definition:
      "New owners who cancel, back out before the property is rented, or are released within 60 days of signing. Exceptions are defined in the compensation plan.",
  },
  {
    kpiName: "Plan-to-Plus Conversions",
    target: 9,
    operator: ">=",
    unit: "count",
    source: ["buildium"],
    bonus: 250,
    steps: [{ at: 5, usd: 125 }, { at: 9, usd: 250 }],
    entryMode: "pulled",
    definition:
      "Existing Limehouse Plan owners upgraded to Limehouse Plus, counted by owner (3 per month). A new client who switches to Plus within 45 days of signing does not count.",
  },
  {
    kpiName: "Google Reviews Generated",
    target: 6,
    operator: ">=",
    unit: "count",
    source: ["google"],
    bonus: 250,
    steps: [{ at: 3, usd: 125 }, { at: 6, usd: 250 }],
    entryMode: "monthly",
    definition: "New Google reviews from owners and partners attributable to this role (2 per month). Entered by month.",
  },
  {
    kpiName: "Lead Response Time",
    target: 1,
    operator: "<=",
    unit: "hours",
    source: ["lead_simple"],
    bonus: 0,
    steps: null,
    entryMode: "pulled",
    definition:
      "Average business hours (Mon-Fri, 9-5 Eastern, excluding federal holidays) from lead assignment to first contact. No bonus attached.",
  },
  {
    kpiName: "Pipeline Accuracy",
    target: 100,
    operator: ">=",
    unit: "percent",
    source: ["lead_simple"],
    bonus: 0,
    steps: null,
    entryMode: "pulled",
    definition: "Leads in LeadSimple with current status, notes, and a scheduled next step. No bonus attached.",
  },
];

function quote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.addColumns("dashboard_kpi_definitions", {
    effective_from: { type: "text", notNull: true, default: "2000-Q1" },
    effective_to: { type: "text" }, // NULL = still in force
    definition: { type: "text" },
    bonus_usd: { type: "numeric" }, // NULL = the role total is split evenly (pre-2027 rows)
    pay_steps: { type: "jsonb" },
    entry_mode: { type: "text", notNull: true, default: "pulled" },
  });
  pgm.addConstraint("dashboard_kpi_definitions", "ck_dashboard_kpi_definitions_entry_mode", {
    check: "entry_mode IN ('pulled','monthly')",
  });

  pgm.dropConstraint("dashboard_kpi_definitions", "uq_dashboard_kpi_definitions_role_kpi_group");
  pgm.addConstraint("dashboard_kpi_definitions", "uq_dashboard_kpi_definitions_role_kpi_group", {
    unique: ["role", "kpi_name", "display_group", "effective_from"],
  });

  pgm.dropConstraint("dashboard_kpi_definitions", "ck_dashboard_kpi_definitions_source_system");
  pgm.addConstraint("dashboard_kpi_definitions", "ck_dashboard_kpi_definitions_source_system", {
    check:
      "source_system <@ ARRAY['buildium','rent_engine','lead_simple','google']::text[] AND array_length(source_system, 1) > 0",
  });

  pgm.sql(`UPDATE dashboard_kpi_definitions SET effective_to = '2026-Q4' WHERE effective_to IS NULL`);

  BDM_ROWS.forEach((row, index) => {
    const steps = row.steps ? `${quote(JSON.stringify(row.steps))}::jsonb` : "NULL";
    const sources = `ARRAY[${row.source.map(quote).join(",")}]::text[]`;
    pgm.sql(
      `INSERT INTO dashboard_kpi_definitions
         (role, kpi_name, display_group, display_label, target_value, target_operator, unit, higher_is_better,
          source_system, max_bonus_usd, sort_order, effective_from, definition, bonus_usd, pay_steps, entry_mode)
       VALUES
         (${quote(BDM_ROLE)}, ${quote(row.kpiName)}, 'team_performance', 'Business Development Manager',
          ${row.target}, ${quote(row.operator)}, ${quote(row.unit)}, ${row.operator === ">="},
          ${sources}, 1000, ${index + 1}, '2027-Q1', ${quote(row.definition)}, ${row.bonus}, ${steps}, ${quote(row.entryMode)})`
    );
  });
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(
    `DELETE FROM dashboard_kpi_snapshots WHERE kpi_definition_id IN
       (SELECT id FROM dashboard_kpi_definitions WHERE role = '${BDM_ROLE}')`
  );
  pgm.sql(`DELETE FROM dashboard_kpi_definitions WHERE role = '${BDM_ROLE}'`);

  pgm.dropConstraint("dashboard_kpi_definitions", "ck_dashboard_kpi_definitions_source_system");
  pgm.addConstraint("dashboard_kpi_definitions", "ck_dashboard_kpi_definitions_source_system", {
    check:
      "source_system <@ ARRAY['buildium','rent_engine','lead_simple']::text[] AND array_length(source_system, 1) > 0",
  });
  pgm.dropConstraint("dashboard_kpi_definitions", "uq_dashboard_kpi_definitions_role_kpi_group");
  pgm.addConstraint("dashboard_kpi_definitions", "uq_dashboard_kpi_definitions_role_kpi_group", {
    unique: ["role", "kpi_name", "display_group"],
  });
  pgm.dropConstraint("dashboard_kpi_definitions", "ck_dashboard_kpi_definitions_entry_mode");
  pgm.dropColumns("dashboard_kpi_definitions", [
    "effective_from",
    "effective_to",
    "definition",
    "bonus_usd",
    "pay_steps",
    "entry_mode",
  ]);
}
