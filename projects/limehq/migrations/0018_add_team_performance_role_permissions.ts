import type { MigrationBuilder } from "node-pg-migrate";

// Dashboard's Team Performance shows each person only the roles they are
// given. All nine go to the Owner role; everyone else is granted by hand on
// the Roles page. See the dashboard's
// docs/limehq-integration/team-performance-permissions.md.
export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    INSERT INTO permission_catalog (module, feature, action, permission_key, label, sort_order) VALUES
      ('dashboard','team_performance_all_roles','view','dashboard.team_performance_all_roles.view','Team Performance: see all roles',61),
      ('dashboard','team_performance_override','edit','dashboard.team_performance_override.edit','Team Performance: enter and override numbers',62),
      ('dashboard','team_performance_portfolio_manager','view','dashboard.team_performance_portfolio_manager.view','Team Performance role: Portfolio Manager',63),
      ('dashboard','team_performance_portfolio_assistant','view','dashboard.team_performance_portfolio_assistant.view','Team Performance role: Portfolio Assistant',64),
      ('dashboard','team_performance_bookkeeper','view','dashboard.team_performance_bookkeeper.view','Team Performance role: Bookkeeping Coordinator',65),
      ('dashboard','team_performance_leasing_specialist','view','dashboard.team_performance_leasing_specialist.view','Team Performance role: Leasing Specialist',66),
      ('dashboard','team_performance_marketing_specialist','view','dashboard.team_performance_marketing_specialist.view','Team Performance role: Marketing Specialist',67),
      ('dashboard','team_performance_administrative_assistant','view','dashboard.team_performance_administrative_assistant.view','Team Performance role: Administrative Assistant',68),
      ('dashboard','team_performance_business_development_manager','view','dashboard.team_performance_business_development_manager.view','Team Performance role: Business Development Manager',69);

    INSERT INTO role_template_permissions (role_template_id, permission_key, granted)
    SELECT rt.id, pc.permission_key, true
    FROM role_templates rt
    CROSS JOIN permission_catalog pc
    WHERE rt.system_role_key = 'owner'
      AND pc.sort_order BETWEEN 61 AND 69
      AND pc.module = 'dashboard';
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  // Grants and overrides cascade from the catalog rows.
  pgm.sql(`
    DELETE FROM permission_catalog
    WHERE module = 'dashboard' AND sort_order BETWEEN 61 AND 69;
  `);
}
