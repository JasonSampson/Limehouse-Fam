import { describe, it, expect } from "vitest";
import { canViewPeriod, visiblePeriod, ALL_ROLES_PERMISSION } from "../../src/auth/teamPerformanceAccess.js";

describe("2026 is only for people who see all roles", () => {
  const staff = ["dashboard.team_performance.view", "dashboard.team_performance_bookkeeper.view"];

  it("shows staff 2027 onward, whatever quarter they ask for", () => {
    expect(visiblePeriod(staff, "2026-Q4")).toBe("2027-Q1");
    expect(visiblePeriod(staff, "2025-Q2")).toBe("2027-Q1");
    expect(visiblePeriod(staff, "2027-Q2")).toBe("2027-Q2");
    expect(canViewPeriod(staff, "2026-Q4")).toBe(false);
  });

  it("leaves everything open to someone who sees all roles", () => {
    expect(visiblePeriod([ALL_ROLES_PERMISSION], "2026-Q4")).toBe("2026-Q4");
  });
});
