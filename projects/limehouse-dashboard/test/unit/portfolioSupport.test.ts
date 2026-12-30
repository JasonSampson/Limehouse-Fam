import { describe, it, expect } from "vitest";
import { finishedMonthEnds, lastBusinessDayOfMonth, overdueAtMonthEnd, overdueRows, type DatedTask } from "../../src/kpi/portfolioSupport.js";
import { scoreRole } from "../../src/kpi/scoring.js";

const task = (over: Partial<DatedTask>): DatedTask => ({
  id: "t1",
  description: "Confirm owner address",
  processName: "standalone",
  createdDate: "2027-01-04",
  dueDate: "2027-01-15",
  completedDate: null,
  ...over,
});

describe("month-end", () => {
  it("is the last business day, skipping weekends and holidays", () => {
    expect(lastBusinessDayOfMonth("2027-01")).toBe("2027-01-29"); // the 31st is a Sunday
    expect(lastBusinessDayOfMonth("2027-05")).toBe("2027-05-28"); // the 31st is Memorial Day
    expect(lastBusinessDayOfMonth("2027-12")).toBe("2027-12-30"); // New Year's Day observed on the 31st
  });

  it("counts only once the day is over", () => {
    expect(finishedMonthEnds("2027-01-01", "2027-01-29", "2027-01-29")).toEqual([]);
    expect(finishedMonthEnds("2027-01-01", "2027-03-31", "2027-03-01")).toEqual(["2027-01-29", "2027-02-26"]);
    expect(finishedMonthEnds("2027-01-01", "2027-03-31", "2027-04-05")).toEqual(["2027-01-29", "2027-02-26", "2027-03-31"]);
  });
});

describe("overdue at month-end", () => {
  const count = (over: Partial<DatedTask>, end = "2027-01-29") => overdueAtMonthEnd([task(over)], end).length;

  it("counts what was due before month-end and not done by the end of it", () => {
    expect(count({ completedDate: "2027-01-29" })).toBe(0);
    expect(count({ completedDate: "2027-02-01" })).toBe(1);
    expect(count({})).toBe(1);
    expect(count({}, "2027-02-26")).toBe(1);
  });

  it("does not count a task due on the day itself, or created after it", () => {
    expect(count({ dueDate: "2027-01-29" })).toBe(0);
    expect(count({ createdDate: "2027-02-02" })).toBe(0);
  });

  it("leaves out anything due before 2027", () => {
    expect(count({ createdDate: "2026-12-01", dueDate: "2026-12-31" })).toBe(0);
    expect(count({ createdDate: "2026-12-01", dueDate: "2027-01-04" })).toBe(1);
  });

  it("keeps a saved month even when the task is gone", () => {
    const saved = [{ monthEnd: "2027-01-29", tasks: [{ id: "gone", dueDate: "2027-01-15" }] }];
    expect(overdueRows(saved, new Map())).toEqual([
      { monthEnd: "2027-01-29", dueDate: "2027-01-15", description: "Not in the records read", processName: "—", completedDate: null },
    ]);
  });

  it("scores a target of none", () => {
    const kpi = (actualValue: number) => ({
      kpiName: "Overdue Tasks at Month-End", hasData: true, actualValue, bonusUsd: 0, paySteps: null,
      targetValue: 0, higherIsBetter: false, targetOperator: "<=" as const, unit: "count", sourceSystem: ["lead_simple"],
    });
    const [none] = scoreRole("administrative_assistant", 0, [kpi(0)]).kpis;
    const [one] = scoreRole("administrative_assistant", 0, [kpi(1)]).kpis;
    expect(one.band).not.toBe(none.band);
  });
});
