import type { MigrationBuilder } from "node-pg-migrate";

// The role is now called Portfolio Coordinator. Label only: the key is what
// the dashboard and existing grants depend on.
function relabel(pgm: MigrationBuilder, label: string): void {
  pgm.sql(`
    UPDATE permission_catalog SET label = '${label}'
    WHERE permission_key = 'dashboard.team_performance_portfolio_assistant.view';
  `);
}

export async function up(pgm: MigrationBuilder): Promise<void> {
  relabel(pgm, "Team Performance role: Portfolio Coordinator");
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  relabel(pgm, "Team Performance role: Portfolio Assistant");
}
