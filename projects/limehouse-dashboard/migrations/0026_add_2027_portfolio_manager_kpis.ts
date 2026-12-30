import type { MigrationBuilder } from "node-pg-migrate";

// Portfolio Manager KPIs from 2027-Q1. Reviewed at year end, so every KPI is
// bonus_usd 0. Google Reviews is a quarter total: 3 a month.
const ROWS = [
  {
    kpiName: "Portfolio Occupancy Rate", target: 95, operator: ">=", unit: "percent", higher: true,
    sources: ["buildium"], entryMode: "pulled",
    definition: "Share of managed units that are occupied.",
  },
  {
    kpiName: "Lease Renewal Rate", target: 70, operator: ">=", unit: "percent", higher: true,
    sources: ["lead_simple"], entryMode: "pulled",
    definition: "Share of leases decided in the last 12 months that renewed.",
  },
  {
    kpiName: "Owner Retention", target: 90, operator: ">=", unit: "percent", higher: true,
    sources: ["buildium", "lead_simple"], entryMode: "pulled",
    definition: "Share of owners from 12 months ago who are still with Limehouse. Owners who sold are not counted.",
  },
  {
    kpiName: "Days on Market", target: 21, operator: "<=", unit: "days", higher: false,
    sources: ["buildium"], entryMode: "pulled",
    definition: "Average days from listing a home to its signed lease, for leases signed this quarter.",
  },
  {
    kpiName: "Delinquency Rate", target: 3, operator: "<=", unit: "percent", higher: false,
    sources: ["buildium"], entryMode: "pulled",
    definition: "Rent and charges from the last 30 days still unpaid on the 30th, as a share of monthly rent. Average of the quarter's months.",
  },
  {
    kpiName: "Google Reviews Generated", target: 9, operator: ">=", unit: "count", higher: true,
    sources: ["google"], entryMode: "monthly",
    definition: "New Google reviews earned through follow-up and review requests: at least 3 a month.",
  },
];

const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;

export async function up(pgm: MigrationBuilder): Promise<void> {
  // Unit numbers and listing dates only.
  pgm.createTable("dashboard_listing_dates", {
    unit_id: { type: "bigint", notNull: true },
    listed_date: { type: "date", notNull: true },
    saved_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.addConstraint("dashboard_listing_dates", "dashboard_listing_dates_pkey", { primaryKey: ["unit_id", "listed_date"] });
  // Totals, and lease numbers with amounts owed. No tenant names.
  pgm.createTable("dashboard_month_end_delinquency", {
    month_end: { type: "date", primaryKey: true },
    owed: { type: "numeric", notNull: true },
    rent_roll: { type: "numeric", notNull: true },
    leases: { type: "jsonb", notNull: true },
    saved_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  ROWS.forEach((row, index) => {
    pgm.sql(
      `INSERT INTO dashboard_kpi_definitions
         (role, kpi_name, display_group, display_label, target_value, target_operator, unit, higher_is_better,
          source_system, max_bonus_usd, sort_order, effective_from, definition, bonus_usd, entry_mode)
       VALUES
         ('portfolio_manager', ${quote(row.kpiName)}, 'team_performance', 'Portfolio Manager', ${row.target}, '${row.operator}', '${row.unit}', ${row.higher},
          ARRAY[${row.sources.map(quote).join(",")}]::text[], 0, ${index + 1}, '2027-Q1', ${quote(row.definition)}, 0, '${row.entryMode}')`
    );
  });
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(
    `DELETE FROM dashboard_kpi_snapshots WHERE kpi_definition_id IN
       (SELECT id FROM dashboard_kpi_definitions WHERE role = 'portfolio_manager' AND effective_from = '2027-Q1')`
  );
  pgm.sql(`DELETE FROM dashboard_kpi_definitions WHERE role = 'portfolio_manager' AND effective_from = '2027-Q1'`);
  pgm.dropTable("dashboard_month_end_delinquency");
  pgm.dropTable("dashboard_listing_dates");
}
