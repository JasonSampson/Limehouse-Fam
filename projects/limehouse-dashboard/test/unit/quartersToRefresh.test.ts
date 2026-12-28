import { describe, it, expect } from "vitest";
import { quartersToRefresh } from "../../src/kpi/period.js";

describe("quartersToRefresh", () => {
  it("also recounts the quarter just ended while it is closing, across the year boundary", () => {
    expect(quartersToRefresh(new Date("2028-01-01T02:00:00Z"))).toEqual([
      { period: "2028-Q1", from: "2028-01-01", to: "2028-03-31", asOf: "2028-01-01" },
      { period: "2027-Q4", from: "2027-10-01", to: "2027-12-31", asOf: "2027-12-31" },
    ]);
  });

  it("stops after two weeks", () => {
    expect(quartersToRefresh(new Date("2027-04-14T12:00:00Z")).map((q) => q.period)).toEqual(["2027-Q2", "2027-Q1"]);
    expect(quartersToRefresh(new Date("2027-04-15T12:00:00Z")).map((q) => q.period)).toEqual(["2027-Q2"]);
  });
});
