import type { MigrationBuilder } from "node-pg-migrate";

// The role is now called Portfolio Support Specialist. Label only: the key is
// what the dashboard and existing grants depend on.
function relabel(pgm: MigrationBuilder, label: string): void {
  pgm.sql(`
    UPDATE permission_catalog SET label = '${label}'
    WHERE permission_key = 'dashboard.team_performance_administrative_assistant.view';
  `);
}

export async function up(pgm: MigrationBuilder): Promise<void> {
  relabel(pgm, "Team Performance role: Portfolio Support Specialist");
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  relabel(pgm, "Team Performance role: Administrative Assistant");
}
