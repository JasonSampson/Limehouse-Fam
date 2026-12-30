import type { MigrationBuilder } from "node-pg-migrate";

// Portfolio Support Specialist KPIs from 2027-Q1. The role replaces
// Administrative Assistant and keeps its internal name, which the LimeHQ
// permission is keyed on. Reviewed at year end, so every KPI is bonus_usd 0.
// Google Reviews is a quarter total: 3 a month.
const ROWS = [
  {
    kpiName: "Task Completion Rate", target: 95, operator: ">=", unit: "percent", higher: true,
    source: "lead_simple", entryMode: "pulled",
    definition: "Share of assigned LeadSimple tasks completed by their due date. An overdue task still open counts as late.",
  },
  {
    kpiName: "Overdue Tasks at Month-End", target: 0, operator: "<=", unit: "count", higher: false,
    source: "lead_simple", entryMode: "pulled",
    definition: "Assigned LeadSimple tasks, due from January 2027, still overdue on the last business day of each month, added up for the quarter.",
  },
  {
    kpiName: "Google Reviews Generated", target: 9, operator: ">=", unit: "count", higher: true,
    source: "google", entryMode: "monthly",
    definition: "New Google reviews earned through follow-up and review requests: at least 3 a month.",
  },
];

const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;

export async function up(pgm: MigrationBuilder): Promise<void> {
  // LeadSimple task numbers and due dates only.
  pgm.createTable("dashboard_month_end_overdue", {
    month_end: { type: "date", primaryKey: true },
    tasks: { type: "jsonb", notNull: true },
    saved_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  ROWS.forEach((row, index) => {
    pgm.sql(
      `INSERT INTO dashboard_kpi_definitions
         (role, kpi_name, display_group, display_label, target_value, target_operator, unit, higher_is_better,
          source_system, max_bonus_usd, sort_order, effective_from, definition, bonus_usd, entry_mode)
       VALUES
         ('administrative_assistant', ${quote(row.kpiName)}, 'team_performance', 'Portfolio Support Specialist', ${row.target}, '${row.operator}', '${row.unit}', ${row.higher},
          ARRAY['${row.source}']::text[], 0, ${index + 1}, '2027-Q1', ${quote(row.definition)}, 0, '${row.entryMode}')`
    );
  });
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(
    `DELETE FROM dashboard_kpi_snapshots WHERE kpi_definition_id IN
       (SELECT id FROM dashboard_kpi_definitions WHERE role = 'administrative_assistant' AND effective_from = '2027-Q1')`
  );
  pgm.sql(`DELETE FROM dashboard_kpi_definitions WHERE role = 'administrative_assistant' AND effective_from = '2027-Q1'`);
  pgm.dropTable("dashboard_month_end_overdue");
}
