import type { MigrationBuilder } from "node-pg-migrate";

// Each upload of the new business tracker spreadsheet. The newest row is the
// one in force; earlier ones are kept, since these figures affect bonus pay.
// Scores are worked out from these rows when read, so nothing is copied into
// snapshots or typed entries.
export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.createTable("dashboard_tracker_uploads", {
    id: "id",
    data: { type: "jsonb", notNull: true },
    uploaded_by: { type: "bigint", notNull: true }, // LimeHQ user id
    uploaded_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.dropTable("dashboard_tracker_uploads");
}
