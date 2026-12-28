import type { MigrationBuilder } from "node-pg-migrate";

// Bookkeeping Coordinator KPIs from 2027-Q1 (the role keeps the internal name
// "bookkeeper", which its LimeHQ permission is keyed on). No quarterly bonus:
// every KPI is bonus_usd 0, and results are reviewed at year end. Shown on
// both Team Performance and CEO View.
//
// Also the daily reconciliation record (Buildium only says where each account
// stands now, so each business day is noted as it happens), and the payout
// dates excused for a cause outside our control.
const ROWS: Array<{ kpiName: string; definition: string }> = [
  {
    kpiName: "Reconciliation Accuracy",
    definition:
      "Share of business days on which every bank account and card was reconciled through the previous business day. An account with nothing new since its last reconciliation counts as current.",
  },
  {
    kpiName: "Rent Processing Accuracy",
    definition: "Rent and deposit transactions processed without errors.",
  },
  {
    kpiName: "Invoice Processing Time",
    definition:
      "Share of bills paid no more than 7 days after the due date. A bill still unpaid 7 days after its due date counts as late.",
  },
  {
    kpiName: "Owner Disbursement Timeliness",
    definition:
      "Share of owner payouts sent on schedule: by the 12th, or later when weekends and holidays require it to allow 5 business days after the 5th, with second-round payouts by the 20th. A reversed payout counts against it. Payouts excused for an outside cause, with a recorded reason, are left out.",
  },
  {
    kpiName: "Vendor Compliance",
    definition: "Active vendors with a tax ID and current insurance on file.",
  },
  {
    kpiName: "1099 Compliance",
    definition: "1099s prepared and distributed by the end of January. Marked by hand once sent.",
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
           ('bookkeeper', ${quote(row.kpiName)}, '${group}', 'Bookkeeping Coordinator', 100, '>=', 'percent', true,
            ARRAY['buildium']::text[], 0, ${index + 1}, '2027-Q1', ${quote(row.definition)}, 0, 'pulled')`
      );
    });
  }

  pgm.createTable("dashboard_reconciliation_checks", {
    check_date: { type: "date", notNull: true },
    bank_account_id: { type: "bigint", notNull: true },
    account_name: { type: "text", notNull: true },
    reconciled_through: { type: "date" },
    is_current: { type: "boolean", notNull: true },
    checked_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.addConstraint("dashboard_reconciliation_checks", "pk_dashboard_reconciliation_checks", {
    primaryKey: ["check_date", "bank_account_id"],
  });

  pgm.createTable("dashboard_payout_excuses", {
    id: "id",
    payout_date: { type: "date", notNull: true },
    reason: { type: "text", notNull: true },
    entered_by: { type: "bigint", notNull: true }, // LimeHQ user id
    entered_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    removed_by: { type: "bigint" },
    removed_at: { type: "timestamptz" },
  });
  pgm.sql(
    `CREATE UNIQUE INDEX uq_dashboard_payout_excuses_live
       ON dashboard_payout_excuses (payout_date) WHERE removed_at IS NULL`
  );
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.dropTable("dashboard_payout_excuses");
  pgm.dropTable("dashboard_reconciliation_checks");
  pgm.sql(
    `DELETE FROM dashboard_kpi_snapshots WHERE kpi_definition_id IN
       (SELECT id FROM dashboard_kpi_definitions WHERE role = 'bookkeeper' AND effective_from = '2027-Q1')`
  );
  pgm.sql(`DELETE FROM dashboard_kpi_definitions WHERE role = 'bookkeeper' AND effective_from = '2027-Q1'`);
}
