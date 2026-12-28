import { describe, it, expect } from "vitest";
import { scoreRole, stepPayout, type KpiInput, type PayStep } from "../../src/kpi/scoring.js";
import { canViewRole, ALL_ROLES_PERMISSION, rolePermissionKey } from "../../src/auth/teamPerformanceAccess.js";
import { resolveKpiValue } from "../../src/db/kpiRepository.js";
import type { KpiEntry } from "../../src/db/kpiEntries.js";

const DOORS: PayStep[] = [{ at: 12, usd: 100 }, { at: 21, usd: 175 }, { at: 30, usd: 250 }];

describe("dollar steps (compensation plan)", () => {
  it("pays each step at its edges", () => {
    expect([11, 12, 20, 21, 29, 30, 45].map((v) => stepPayout(v, DOORS, true))).toEqual([0, 100, 100, 175, 175, 250, 250]);
  });

  it("pays the comeback goal only at zero", () => {
    expect([0, 1].map((v) => stepPayout(v, [{ at: 0, usd: 250 }], false))).toEqual([250, 0]);
  });
});

describe("scoreRole with per-KPI amounts", () => {
  const kpi = (overrides: Partial<KpiInput>): KpiInput => ({
    kpiName: "New Doors Signed",
    hasData: true,
    actualValue: 21,
    targetValue: 30,
    higherIsBetter: true,
    targetOperator: ">=",
    unit: "count",
    sourceSystem: ["lead_simple"],
    bonusUsd: 250,
    paySteps: DOORS,
    ...overrides,
  });

  it("totals each KPI's own amount and ignores unpaid KPIs in the percent", () => {
    const result = scoreRole("business_development_manager", 1000, [
      kpi({}),
      kpi({ kpiName: "Comebacks", hasData: false, actualValue: null }),
      kpi({ kpiName: "Lead Response Time", actualValue: 9, targetValue: 1, higherIsBetter: false, bonusUsd: 0, paySteps: null }),
    ]);
    expect(result.maxBonusUsd).toBe(500);
    expect(result.totalPayoutUsd).toBe(175);
    expect(result.percentOfMax).toBe(70);
    expect(result.scoredKpiCount).toBe(1);
  });
});

describe("who can see a role", () => {
  it("needs that role's box, or see-all", () => {
    expect(canViewRole([rolePermissionKey("bookkeeper")], "bookkeeper")).toBe(true);
    expect(canViewRole([rolePermissionKey("bookkeeper")], "portfolio_manager")).toBe(false);
    expect(canViewRole([ALL_ROLES_PERMISSION], "portfolio_manager")).toBe(true);
    expect(canViewRole(["dashboard.team_performance.view"], "bookkeeper")).toBe(false);
  });
});

describe("typed figures", () => {
  const entry = (overrides: Partial<KpiEntry>): KpiEntry => ({
    id: 1,
    role: "business_development_manager",
    kpiName: "New Doors Signed",
    period: "2027-Q1",
    month: null,
    value: 25,
    doorsRemoved: 0,
    reason: "signed on the last day",
    enteredBy: 1,
    enteredAt: "2027-03-31T00:00:00Z",
    ...overrides,
  });
  const doors = { role: "business_development_manager", kpiName: "New Doors Signed", entryMode: "pulled" as const };

  it("lets an override replace the pulled number and keeps the pulled one visible", () => {
    expect(resolveKpiValue(doors, 20, [entry({})])).toMatchObject({ value: 25, pulledValue: 20 });
  });

  it("takes comeback doors off the pulled count", () => {
    const comeback = entry({ kpiName: "Comebacks", value: 1, doorsRemoved: 2 });
    expect(resolveKpiValue(doors, 20, [comeback]).value).toBe(18);
  });

  it("adds up monthly entries, with no data until one exists", () => {
    const reviews = { role: "business_development_manager", kpiName: "Google Reviews Generated", entryMode: "monthly" as const };
    const jan = entry({ kpiName: reviews.kpiName, month: "2027-01", value: 2 });
    const feb = entry({ id: 2, kpiName: reviews.kpiName, month: "2027-02", value: 3 });
    expect(resolveKpiValue(reviews, null, [jan, feb]).value).toBe(5);
    expect(resolveKpiValue(reviews, null, []).value).toBeNull();
  });
});

