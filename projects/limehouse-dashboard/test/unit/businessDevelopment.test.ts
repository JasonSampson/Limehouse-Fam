import { describe, it, expect } from "vitest";
import {
  doorsForUnits,
  newDoorRows,
  countNewDoors,
  leadResponseRows,
  averageResponseHours,
  planConversionRows,
  type OwnerLead,
  type PlanFeeEntry,
} from "../../src/kpi/businessDevelopment.js";
import type { OwnerGroup } from "../../src/kpi/owners.js";

function lead(overrides: Partial<OwnerLead>): OwnerLead {
  return {
    id: "1",
    name: "Lead",
    created_at: "2027-01-05T15:00:00Z", // Tuesday 10:00 AM Eastern
    last_assigned_at: "2027-01-05T15:00:00Z",
    first_contacted_at: "2027-01-05T15:30:00Z",
    closed_at: null,
    num_units: 1,
    stage: { name: "Made Contact", status: "active" },
    properties: [],
    ...overrides,
  };
}

const won = { name: "Won/Agreement Signed", status: "won" };

describe("new doors", () => {
  it("applies multi-family credit at each boundary", () => {
    expect([1, 2, 4, 5, 9, 10, 40].map(doorsForUnits)).toEqual([1, 2, 2, 4, 4, 6, 6]);
    expect(doorsForUnits(null)).toBe(1);
  });

  it("counts won leads signed inside the window, one credit per property", () => {
    const rows = newDoorRows(
      [
        lead({ stage: won, closed_at: "2027-01-10T15:00:00Z", properties: [{ address: "a", unit_count: 4 }, { address: "b", unit_count: 1 }] }),
        lead({ stage: won, closed_at: "2026-12-31T15:00:00Z" }),
        lead({ stage: { name: "Lost - Pricing", status: "lost" }, closed_at: "2027-01-10T15:00:00Z" }),
      ],
      "2027-01-01",
      "2027-03-31"
    );
    expect(rows).toHaveLength(1);
    expect(countNewDoors(rows)).toBe(3);
  });
});

describe("lead response time", () => {
  it("measures business hours from assignment to first contact", () => {
    const rows = leadResponseRows([lead({})], "2027-01-01", "2027-03-31");
    expect(averageResponseHours(rows)).toBe(0.5);
  });

  it("keeps counting a lead nobody has contacted", () => {
    const rows = leadResponseRows([lead({ first_contacted_at: null })], "2027-01-01", "2027-03-31", new Date("2027-01-05T18:00:00Z"));
    expect(rows[0].hours).toBe(3);
  });

  it("uses the arrival time when a reassignment happened after first contact", () => {
    const rows = leadResponseRows([lead({ last_assigned_at: "2027-01-08T15:00:00Z" })], "2027-01-01", "2027-03-31");
    expect(rows[0].hours).toBe(0.5);
  });

  it("leaves out invalid and duplicate leads, and reports no data for none", () => {
    const rows = leadResponseRows([lead({ stage: { name: "Duplicate", status: "invalid" } })], "2027-01-01", "2027-03-31");
    expect(averageResponseHours(rows)).toBeNull();
  });
});

describe("plan-to-plus conversions", () => {
  const owner = (names: string[], propertyIds: string[]): OwnerGroup => ({ names, propertyIds, active: true, earliestStart: null, latestEnd: null });
  const fee = (propertyId: number, date: string, plan: "plan" | "plus"): PlanFeeEntry => ({ propertyId, date, plan });

  it("counts an owner once when their first Plus fee falls in the window after Plan fees", () => {
    const rows = planConversionRows(
      [owner(["A"], ["1", "2"])],
      [fee(1, "2026-10-05", "plan"), fee(2, "2026-10-05", "plan"), fee(1, "2027-01-05", "plus"), fee(2, "2027-02-05", "plus")],
      "2027-01-01",
      "2027-03-31"
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].firstPlusDate).toBe("2027-01-05");
  });

  it("does not count a new client who switches to Plus soon after signing on Plan", () => {
    const rows = planConversionRows(
      [owner(["Days later"], ["1"]), owner(["Next month"], ["2"])],
      [fee(1, "2027-01-13", "plan"), fee(1, "2027-01-19", "plus"), fee(2, "2027-01-05", "plan"), fee(2, "2027-02-05", "plus")],
      "2027-01-01",
      "2027-03-31"
    );
    expect(rows).toEqual([]);
  });

  it("treats a switch on day 45 as too soon and day 46 as a conversion", () => {
    const count = (plusDate: string) =>
      planConversionRows([owner(["A"], ["1"])], [fee(1, "2027-01-01", "plan"), fee(1, plusDate, "plus")], "2027-01-01", "2027-03-31").length;
    expect([count("2027-02-15"), count("2027-02-16")]).toEqual([0, 1]);
  });

  it("ignores owners who signed straight onto Plus and owners already on Plus", () => {
    const rows = planConversionRows(
      [owner(["New"], ["1"]), owner(["Already"], ["2"])],
      [fee(1, "2027-01-05", "plus"), fee(2, "2026-06-05", "plan"), fee(2, "2026-07-05", "plus"), fee(2, "2027-01-05", "plus")],
      "2027-01-01",
      "2027-03-31"
    );
    expect(rows).toEqual([]);
  });
});

describe("unit count fallback", () => {
  it("uses the lead's own unit count when its single property has none", () => {
    const rows = newDoorRows(
      [lead({ stage: won, closed_at: "2027-01-10T15:00:00Z", num_units: 4, properties: [{ address: "a", unit_count: null }] })],
      "2027-01-01",
      "2027-03-31"
    );
    expect(countNewDoors(rows)).toBe(2);
  });
});
