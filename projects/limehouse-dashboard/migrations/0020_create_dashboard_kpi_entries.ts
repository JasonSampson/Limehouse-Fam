import type { MigrationBuilder } from "node-pg-migrate";

// Numbers a person typed in: a quarter override of a pulled KPI (month IS
// NULL), or one month's figure for a KPI that is always typed (Google
// reviews). Keyed by role + KPI name, not definition id, so one entry applies
// to both the Team Performance and CEO View rows for the same KPI.
//
// Kept separate from dashboard_kpi_snapshots so the scheduled refresh can
// never overwrite it. Rows are never deleted: replacing or removing an entry
// stamps removed_at, because these figures affect bonus pay.
export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.createTable("dashboard_kpi_entries", {
    id: "id",
    role: { type: "text", notNull: true },
    kpi_name: { type: "text", notNull: true },
    period: { type: "text", notNull: true }, // 'YYYY-Qn'
    month: { type: "text" }, // 'YYYY-MM', or NULL for a quarter override
    value: { type: "numeric", notNull: true },
    doors_removed: { type: "integer", notNull: true, default: 0 }, // comeback entries only
    reason: { type: "text", notNull: true, default: "" },
    entered_by: { type: "bigint", notNull: true }, // LimeHQ user id
    entered_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    removed_by: { type: "bigint" },
    removed_at: { type: "timestamptz" },
  });
  pgm.addConstraint("dashboard_kpi_entries", "ck_dashboard_kpi_entries_value", { check: "value >= 0" });
  pgm.addConstraint("dashboard_kpi_entries", "ck_dashboard_kpi_entries_doors", { check: "doors_removed >= 0" });
  // At most one live entry per slot.
  pgm.sql(
    `CREATE UNIQUE INDEX uq_dashboard_kpi_entries_live
       ON dashboard_kpi_entries (role, kpi_name, period, COALESCE(month, ''))
       WHERE removed_at IS NULL`
  );
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.dropTable("dashboard_kpi_entries");
}
