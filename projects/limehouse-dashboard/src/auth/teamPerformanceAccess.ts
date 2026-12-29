// Who sees which role on Team Performance. Each person sees only the roles
// whose box is checked for them in LimeHQ, unless they hold "see all roles".
// Checked on the server — the page only receives what the person may see.
//
// Every key here has to exist in LimeHQ's permission catalog (see
// docs/limehq-integration/team-performance-permissions.md). Until it does,
// nobody holds it, so the page shows no roles.
export const ALL_ROLES_PERMISSION = "dashboard.team_performance_all_roles.view";
export const OVERRIDE_PERMISSION = "dashboard.team_performance_override.edit";

// Everything before the 2027 KPIs stays behind the scenes: only people who
// see all roles can open it. Enforced on the server, like the roles.
export const FIRST_STAFF_PERIOD = "2027-Q1";
export const FIRST_STAFF_DATE = "2027-01-01";

export function canViewPeriod(permissions: string[], period: string): boolean {
  return permissions.includes(ALL_ROLES_PERMISSION) || period >= FIRST_STAFF_PERIOD;
}

// The quarter to show someone who asked for this one.
export function visiblePeriod(permissions: string[], period: string): string {
  return canViewPeriod(permissions, period) ? period : FIRST_STAFF_PERIOD;
}

export function rolePermissionKey(role: string): string {
  return `dashboard.team_performance_${role}.view`;
}

export function canViewRole(permissions: string[], role: string): boolean {
  return permissions.includes(ALL_ROLES_PERMISSION) || permissions.includes(rolePermissionKey(role));
}
