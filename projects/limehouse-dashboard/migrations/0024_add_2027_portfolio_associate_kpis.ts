import type { MigrationBuilder } from "node-pg-migrate";

// Portfolio Associate KPIs from 2027-Q1. The role replaces Leasing Specialist
// and keeps its internal name, which the LimeHQ permission is keyed on. There
// is no quarterly bonus, so every KPI is bonus_usd 0. Google Reviews is a
// quarter total: 3 a month.
const ROWS = [
  {
    kpiName: "Showings Completed as Scheduled", target: 95, unit: "percent", source: "rent_engine", entryMode: "pulled",
    definition: "Share of the associate's accompanied showings completed as scheduled. One they cancel counts against it. One property at one time is one showing.",
  },
  {
    kpiName: "Inquiry Response", target: 95, unit: "percent", source: "rent_engine", entryMode: "pulled",
    definition: "When a renter writes or calls in, a person replies by the end of the next business day.",
  },
  {
    kpiName: "New-Management & Move-In Inspections", target: 100, unit: "percent", source: "lead_simple", entryMode: "pulled",
    definition: "Share of move-in inspections, and new-management inspections where a tenant is already in place, completed by the scheduled date.",
  },
  {
    kpiName: "Resident Inspect Orders", target: 100, unit: "percent", source: "lead_simple", entryMode: "pulled",
    definition: "Share of periodic and annual inspections ordered in Resident Inspect by their due date.",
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
  // Prospect numbers and times only: no names, phone numbers or messages.
  pgm.createTable("dashboard_inquiry_checks", {
    prospect_id: { type: "bigint", primaryKey: true },
    first_contact_at: { type: "timestamptz" },
    replied_at: { type: "timestamptz" },
    settled: { type: "boolean", notNull: true },
    checked_at: { type: "timestamptz", notNull: true },
  });
  ROWS.forEach((row, index) => {
    pgm.sql(
      `INSERT INTO dashboard_kpi_definitions
         (role, kpi_name, display_group, display_label, target_value, target_operator, unit, higher_is_better,
          source_system, max_bonus_usd, sort_order, effective_from, definition, bonus_usd, entry_mode)
       VALUES
         ('leasing_specialist', ${quote(row.kpiName)}, 'team_performance', 'Portfolio Associate', ${row.target}, '>=', '${row.unit}', true,
          ARRAY['${row.source}']::text[], 0, ${index + 1}, '2027-Q1', ${quote(row.definition)}, 0, '${row.entryMode}')`
    );
  });
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(
    `DELETE FROM dashboard_kpi_snapshots WHERE kpi_definition_id IN
       (SELECT id FROM dashboard_kpi_definitions WHERE role = 'leasing_specialist' AND effective_from = '2027-Q1')`
  );
  pgm.sql(`DELETE FROM dashboard_kpi_definitions WHERE role = 'leasing_specialist' AND effective_from = '2027-Q1'`);
  pgm.dropTable("dashboard_inquiry_checks");
}
