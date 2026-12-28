// Who sees which role on Team Performance. Each person sees only the roles
// whose box is checked for them in LimeHQ, unless they hold "see all roles".
// Checked on the server — the page only receives what the person may see.
//
// Every key here has to exist in LimeHQ's permission catalog (see
// docs/limehq-integration/team-performance-permissions.md). Until it does,
// nobody holds it, so the page shows no roles.
export const ALL_ROLES_PERMISSION = "dashboard.team_performance_all_roles.view";
export const OVERRIDE_PERMISSION = "dashboard.team_performance_override.edit";

export function rolePermissionKey(role: string): string {
  return `dashboard.team_performance_${role}.view`;
}

export function canViewRole(permissions: string[], role: string): boolean {
  return permissions.includes(ALL_ROLES_PERMISSION) || permissions.includes(rolePermissionKey(role));
}
