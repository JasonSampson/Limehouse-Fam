import { describe, it, expect } from "vitest";
import type { BuildiumLease, BuildiumOwner, BuildiumProperty, LeaseBalance } from "../../src/buildium/client.js";
import type { LeadSimpleProcess } from "../../src/leadsimple/client.js";
import {
  averageDays,
  currentMonthOwed,
  daysOnMarketRows,
  delinquencyAverage,
  leasesOnUnits,
  measureDate,
  missedMonths,
  monthEndCapture,
  ownerRetention,
} from "../../src/kpi/portfolioManager.js";

const balance = (over: Partial<LeaseBalance>): LeaseBalance => ({
  leaseId: "1",
  propertyId: "1",
  balance: 0,
  balance0To30: 0,
  evictionPendingDate: null,
  balancesByGl: [],
  ...over,
});

describe("delinquency", () => {
  it("measures on the 30th, or the last day of February", () => {
    expect(measureDate("2027-01")).toBe("2027-01-30");
    expect(measureDate("2027-02")).toBe("2027-02-28");
    expect(measureDate("2028-02")).toBe("2028-02-29");
  });

  it("replaces its reading on the day, and only fills a gap afterwards", () => {
    expect(monthEndCapture("2027-01-29")).toBeNull();
    expect(monthEndCapture("2027-01-30")).toEqual({ monthEnd: "2027-01-30", replace: true });
    expect(monthEndCapture("2027-01-31")).toEqual({ monthEnd: "2027-01-30", replace: false });
    expect(monthEndCapture("2027-02-01")).toBeNull();
  });

  it("names the finished months that have no reading", () => {
    expect(missedMonths("2027-01-01", "2027-03-31", "2027-03-30", ["2027-01-30"])).toEqual(["2027-02-28"]);
    expect(missedMonths("2027-01-01", "2027-03-31", "2027-01-30", [])).toEqual([]);
  });

  it("counts only this month's unpaid charges", () => {
    const { owed, leases } = currentMonthOwed([
      balance({ leaseId: "a", balance: 2500, balance0To30: 1500 }),
      balance({ leaseId: "b", balance: 200, balance0To30: 900 }),
      balance({ leaseId: "c", balance: 800, balance0To30: 0 }),
      balance({ leaseId: "d", balance: -50, balance0To30: 0 }),
    ]);
    expect(owed).toBe(1700);
    expect(leases.map((l) => l.leaseId)).toEqual(["a", "b"]);
  });

  it("refuses to read a missing figure as nothing owed", () => {
    expect(() => currentMonthOwed([balance({ balance: 100, balance0To30: undefined })])).toThrow();
  });

  it("averages the saved months", () => {
    expect(delinquencyAverage([])).toBeNull();
    expect(delinquencyAverage([{ owed: 2, rentRoll: 100 }, { owed: 4, rentRoll: 100 }])).toBe(3);
  });
});

const lease = (over: Partial<BuildiumLease>): BuildiumLease =>
  ({
    Id: 1,
    PropertyId: 10,
    UnitId: 100,
    LeaseFromDate: "2025-01-01",
    LeaseToDate: "2027-12-31",
    CreatedDateTime: "2027-02-01T15:00:00Z",
    ...over,
  }) as BuildiumLease;

describe("occupancy", () => {
  it("ignores an active lease on a unit that isn't being counted", () => {
    const leases = [lease({ UnitId: 100 }), lease({ Id: 2, UnitId: 999 })];
    expect(leasesOnUnits(leases, [{ Id: 100 }]).map((l) => l.UnitId)).toEqual([100]);
  });
});

describe("days on market", () => {
  const listed = (listedDate: string, unitId = 100) => ({ unitId, listedDate });

  it("runs from the first listing of the vacancy to the lease record", () => {
    const rows = daysOnMarketRows([lease({})], [listed("2027-01-20"), listed("2027-01-12")], "2027-01-01", "2027-03-31");
    expect(rows[0]).toMatchObject({ listedDate: "2027-01-12", signedDate: "2027-02-01", days: 20 });
    expect(averageDays(rows)).toBe(20);
  });

  it("ignores a listing from before the unit's previous lease", () => {
    const rows = daysOnMarketRows(
      [lease({ Id: 1, CreatedDateTime: "2026-06-01T15:00:00Z" }), lease({ Id: 2 })],
      [listed("2026-05-01")],
      "2027-01-01",
      "2027-03-31"
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].days).toBeNull();
  });

  it("never rounds an average down to the target", () => {
    const row = (days: number) => ({ unitId: 1, propertyId: 1, signedDate: "2027-02-01", listedDate: "2027-01-01", days });
    expect(averageDays([row(21), row(21), row(22)])).toBe(22);
  });

  it("leaves a lease with no listing out of the average", () => {
    const rows = daysOnMarketRows(
      [lease({}), lease({ Id: 2, UnitId: 200 })],
      [listed("2027-01-22")],
      "2027-01-01",
      "2027-03-31"
    );
    expect(averageDays(rows)).toBe(10);
  });
});

const owner = (id: number, propertyIds: number[], over: Partial<BuildiumOwner> = {}): BuildiumOwner =>
  ({
    Id: id,
    FirstName: "Owner",
    LastName: String(id),
    CompanyName: null,
    ManagementAgreementStartDate: "2020-01-01",
    ManagementAgreementEndDate: null,
    PropertyIds: propertyIds,
    ...over,
  }) as BuildiumOwner;

const property = (id: number, active: boolean): BuildiumProperty =>
  ({ Id: id, Name: `${id} Main Street`, IsActive: active, Address: { AddressLine1: `${id} Main Street` } }) as BuildiumProperty;

const renewalFile = (id: number, stage: string): LeadSimpleProcess =>
  ({
    id: String(id),
    name: "Lease Renewal",
    created_at: "2026-05-01T00:00:00Z",
    updated_at: "2026-06-01T00:00:00Z",
    closed_at: "2026-06-01T00:00:00Z",
    stage: { id: "s", name: stage, status: "canceled" },
    properties: [{ address: `${id} Main Street, Norfolk, VA` }],
  }) as unknown as LeadSimpleProcess;

// A property that left on the given date.
const ended = (id: number, date: string) => lease({ Id: id, PropertyId: id, UnitId: id, LeaseToDate: date });

describe("owner retention", () => {
  const run = (owners: BuildiumOwner[], properties: BuildiumProperty[], stages: LeadSimpleProcess[] = []) =>
    ownerRetention(
      owners,
      properties,
      properties.filter((p) => !p.IsActive).map((p) => ended(p.Id, "2026-06-30")),
      stages,
      "2027-03-31",
      "2027-03-31"
    );

  it("counts an owner who left and not one who sold", () => {
    const result = run(
      [owner(1, [1]), owner(2, [2]), owner(3, [3])],
      [property(1, true), property(2, false), property(3, false)],
      [renewalFile(2, "Owner Terminating Management"), renewalFile(3, "Owner Selling Property")]
    );
    expect([result.kept, result.lost, result.sold]).toEqual([1, 1, 1]);
    expect(result.ratePercent).toBe(50);
  });

  it("counts a departure with no reason on file", () => {
    const result = run([owner(1, [1])], [property(1, false)]);
    expect(result.rows[0]).toMatchObject({ status: "lost", reason: "no reason on the renewal file" });
  });

  it("counts an owner as gone once inactive, even with the last lease still running", () => {
    const result = ownerRetention(
      [owner(1, [1])],
      [property(1, false)],
      [ended(1, "2027-12-31")],
      [],
      "2027-03-31",
      "2027-03-31"
    );
    expect(result.rows[0]).toMatchObject({ status: "lost", leftDate: "2027-03-31" });
  });

  it("does not count, in a finished quarter, an owner who left after it", () => {
    for (const leaseEnd of ["2027-04-08", "2027-12-31"]) {
      const result = ownerRetention([owner(1, [1])], [property(1, false)], [ended(1, leaseEnd)], [], "2027-03-31", "2027-04-10");
      expect(result.rows[0]).toMatchObject({ status: "kept" });
    }
  });

  it("uses a given leaving date only where Buildium has none", () => {
    const run = (over: Partial<BuildiumOwner>) =>
      ownerRetention([owner(1, [627503], over)], [property(627503, false)], [ended(627503, "2027-08-31")], [], "2027-03-31", "2027-03-31");
    expect(run({}).rows[0].leftDate).toBe("2026-11-30");
    expect(run({ ManagementAgreementEndDate: "2026-10-15" }).rows[0].leftDate).toBe("2026-10-15");
  });

  it("counts an owner who came back only from the day they came back", () => {
    const run = (asOf: string) =>
      ownerRetention([owner(1, [605595])], [property(605595, false)], [ended(605595, "2027-07-31")], [], asOf, asOf);
    expect(run("2027-03-31").rows).toEqual([]);
    expect(run("2027-06-30").rows[0]).toMatchObject({ status: "lost", leftDate: "2026-11-30" });
  });

  it("keeps an owner who still has another property, and counts co-owners once", () => {
    const result = run([owner(1, [1, 2]), owner(2, [2])], [property(1, false), property(2, true)]);
    expect([result.kept, result.lost]).toEqual([1, 0]);
  });

  it("leaves out owners who arrived during the year and those who left before it", () => {
    const newcomer = owner(1, [1], { ManagementAgreementStartDate: "2026-09-01" });
    const longGone = owner(2, [2]);
    const result = ownerRetention(
      [newcomer, longGone],
      [property(1, true), property(2, false)],
      [ended(2, "2025-01-31")],
      [],
      "2027-03-31",
      "2027-03-31"
    );
    expect(result.rows).toEqual([]);
    expect(result.ratePercent).toBeNull();
  });
});
