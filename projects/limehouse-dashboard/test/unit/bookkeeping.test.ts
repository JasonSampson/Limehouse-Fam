import { describe, it, expect } from "vitest";
import {
  reconciliationShare,
  invoiceRows,
  invoicePercent,
  payoutRows,
  payoutPercent,
  firstRoundDue,
  type ReconciliationCheck,
  type OwnerPayout,
} from "../../src/kpi/bookkeeping.js";
import { isBusinessDay, previousBusinessDay, nextBusinessDayOnOrAfter } from "../../src/kpi/businessHours.js";
import { scoreRole, type KpiInput } from "../../src/kpi/scoring.js";

describe("business days", () => {
  it("skips weekends and holidays, including New Year's observed on December 31", () => {
    expect(previousBusinessDay("2026-12-28")).toBe("2026-12-24");
    expect(nextBusinessDayOnOrAfter("2027-06-12")).toBe("2027-06-14");
    expect(isBusinessDay("2027-12-31")).toBe(false);
  });
});

describe("reconciliation share", () => {
  const check = (date: string, isCurrent: boolean, accountName = "Operating"): ReconciliationCheck => ({
    date, accountName, reconciledThrough: null, isCurrent,
  });

  it("needs every account current for a day to count", () => {
    const checks = [check("2027-01-04", true), check("2027-01-04", false, "Escrow"), check("2027-01-05", true)];
    expect(reconciliationShare(checks, "2027-01-01", "2027-03-31", "2027-01-20")).toBe(50);
  });

  it("does not count today against anyone until the day is over", () => {
    const checks = [check("2027-01-04", true), check("2027-01-05", false)];
    expect(reconciliationShare(checks, "2027-01-01", "2027-03-31", "2027-01-05")).toBe(100);
    expect(reconciliationShare([], "2027-01-01", "2027-03-31", "2027-01-05")).toBeNull();
  });
});

describe("invoice timing", () => {
  const bill = (dueDate: string, paidDate: string | null) => ({ vendorId: 1, billDate: dueDate, dueDate, paidDate });

  it("is on time through the 7th day after due, and late when unpaid past it", () => {
    const rows = invoiceRows(
      [bill("2027-01-04", "2027-01-11"), bill("2027-01-04", "2027-01-12"), bill("2027-01-04", null)],
      "2027-01-01", "2027-03-31", "2027-02-01"
    );
    expect(rows.filter((r) => r.onTime)).toHaveLength(1);
    expect(invoicePercent(rows)).toBe(33.3);
  });

  it("judges a bill in the quarter its deadline falls in, and not before the deadline", () => {
    expect(invoiceRows([bill("2027-03-30", null)], "2027-01-01", "2027-03-31", "2027-05-01")).toEqual([]);
    expect(invoiceRows([bill("2027-03-30", null)], "2027-04-01", "2027-06-30", "2027-05-01")).toHaveLength(1);
  });

  it("keeps a bill paid after the quarter ended counted as late in that quarter", () => {
    const rows = invoiceRows([bill("2027-03-10", "2027-04-05")], "2027-01-01", "2027-03-31", "2027-05-01");
    expect(rows.map((r) => r.onTime)).toEqual([false]);
  });

  it("waits until an unpaid bill's last day has passed", () => {
    expect(invoiceRows([bill("2027-01-04", null)], "2027-01-01", "2027-01-11", "2027-01-11")).toEqual([]);
    expect(invoiceRows([bill("2027-01-04", null)], "2027-01-01", "2027-01-12", "2027-01-12")).toHaveLength(1);
  });
});

describe("owner payouts", () => {
  const payout = (date: string, propertyId = 1, reversed = false): OwnerPayout => ({ date, propertyId, amount: 100, reversed });
  const rounds = (payouts: OwnerPayout[]) => payoutRows(payouts, "2027-01-01", "2027-12-31").map((r) => r.round);

  it("is due on the 12th, or later when weekends and holidays require it", () => {
    const due = ["2026-04", "2026-07", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01"].map(firstRoundDue);
    expect(due).toEqual([
      "2026-04-13", "2026-07-13", "2026-09-14", "2026-10-13", "2026-11-13", "2026-12-14", "2027-01-12",
    ]);
  });

  it("accepts the due date, and a second round by the 20th", () => {
    expect(rounds([payout("2027-06-14"), payout("2027-06-21")])).toEqual(["first", "second"]); // 12th and 20th are weekends
  });

  it("counts a property paid only in the second round, and calls after the 20th late", () => {
    expect(rounds([payout("2027-01-19")])).toEqual(["second"]);
    expect(rounds([payout("2027-01-25")])).toEqual(["late"]);
  });

  it("leaves an excused date's late payouts out, without touching its on-time ones", () => {
    const rows = payoutRows(
      [payout("2027-01-12", 1), payout("2027-01-25", 2), payout("2027-01-25", 3)],
      "2027-01-01", "2027-03-31",
      [{ date: "2027-01-25", reason: "processor outage" }, { date: "2027-01-12", reason: "not needed" }]
    );
    expect(rows.map((r) => r.excused)).toEqual(["processor outage", "processor outage", undefined]);
    expect(payoutPercent(rows)).toBe(100);
  });

  it("counts a reversed payout once, as failed", () => {
    const rows = payoutRows([payout("2027-01-11"), payout("2027-01-13", 1, true)], "2027-01-01", "2027-03-31");
    expect(rows.map((r) => r.round)).toEqual(["reversed"]);
    expect(payoutPercent(rows)).toBe(0);
    expect(payoutPercent(payoutRows([], "2027-01-01", "2027-03-31"))).toBeNull();
  });
});

describe("a role with no bonus", () => {
  it("shows the share of KPIs on target and pays nothing", () => {
    const kpi = (actualValue: number | null): KpiInput => ({
      kpiName: "k", hasData: actualValue !== null, actualValue, targetValue: 100, higherIsBetter: true,
      targetOperator: ">=", unit: "percent", sourceSystem: ["buildium"], bonusUsd: 0, paySteps: null,
    });
    const result = scoreRole("bookkeeper", 0, [kpi(100), kpi(98), kpi(null)]);
    expect([result.percentOfMax, result.scoredKpiCount, result.totalPayoutUsd, result.maxBonusUsd]).toEqual([50, 2, 0, 0]);
  });
});
