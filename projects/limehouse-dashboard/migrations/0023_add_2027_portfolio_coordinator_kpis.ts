import type { MigrationBuilder } from "node-pg-migrate";

// Portfolio Coordinator KPIs from 2027-Q1. The role replaces Portfolio
// Assistant and keeps its internal name, which the LimeHQ permission is keyed
// on. The quarterly bonus amount is not set yet, so every KPI is bonus_usd 0
// until it is. Google Reviews is a quarter total: 3 a month.
const ROWS = [
  {
    kpiName: "Applicant Response Timeliness", target: 95, unit: "percent", source: "lead_simple", entryMode: "pulled",
    definition: "Share of applications emailed within 24 hours of arriving. Weekends and holidays don't count.",
  },
  {
    kpiName: "Application Processing Time", target: 48, operator: "<=", unit: "hours", source: "lead_simple", entryMode: "pulled",
    definition: "Average hours from a completed application to handing it to the Portfolio Manager for a decision. Weekends and holidays don't count.",
  },
  {
    kpiName: "Renewal Offer Timeliness", target: 100, unit: "percent", source: "lead_simple", entryMode: "pulled",
    definition: "Share of tenant renewal offers sent at least 90 days before the lease ends.",
  },
  {
    kpiName: "Task Completion Rate", target: 95, unit: "percent", source: "lead_simple", entryMode: "pulled",
    definition: "Share of assigned LeadSimple tasks completed by their due date. An overdue task still open counts as late.",
  },
  {
    kpiName: "Google Reviews Generated", target: 9, unit: "count", source: "google", entryMode: "monthly",
    definition: "New Google reviews earned through follow-up and review requests: at least 3 a month.",
  },
];

const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;

export async function up(pgm: MigrationBuilder): Promise<void> {
  for (const group of ["team_performance", "ceo_view"]) {
    ROWS.forEach((row, index) => {
      pgm.sql(
        `INSERT INTO dashboard_kpi_definitions
           (role, kpi_name, display_group, display_label, target_value, target_operator, unit, higher_is_better,
            source_system, max_bonus_usd, sort_order, effective_from, definition, bonus_usd, entry_mode)
         VALUES
           ('portfolio_assistant', ${quote(row.kpiName)}, '${group}', 'Portfolio Coordinator', ${row.target}, '${row.operator ?? ">="}', '${row.unit}', ${row.operator !== "<="},
            ARRAY['${row.source}']::text[], 0, ${index + 1}, '2027-Q1', ${quote(row.definition)}, 0, '${row.entryMode}')`
      );
    });
  }
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(
    `DELETE FROM dashboard_kpi_snapshots WHERE kpi_definition_id IN
       (SELECT id FROM dashboard_kpi_definitions WHERE role = 'portfolio_assistant' AND effective_from = '2027-Q1')`
  );
  pgm.sql(`DELETE FROM dashboard_kpi_definitions WHERE role = 'portfolio_assistant' AND effective_from = '2027-Q1'`);
}
