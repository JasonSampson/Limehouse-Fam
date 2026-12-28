import { describe, it, expect } from "vitest";
import { isComeback, trackerQuarter, trackerReviewsByMonth, parseTracker, type TrackerData, type TrackerProperty } from "../../src/kpi/tracker.js";
import { readWorkbook } from "../../src/lib/xlsxRead.js";
import { resolveKpiValue, sheetFigure } from "../../src/db/kpiRepository.js";

const property = (o: Partial<TrackerProperty>): TrackerProperty => ({
  owner: "Owner A", address: "1 Main", units: 1, signed: "2027-01-05", cancelled: null, reason: "", decision: "", ...o,
});
const data: TrackerData = {
  properties: [
    property({}),
    property({ owner: "Owner B", units: 4 }),
    property({ owner: "Owner C", cancelled: "2027-02-10", reason: "Owner cancelled management" }),
  ],
  upgrades: [
    { owner: "Old", firstSigned: "2025-05-01", switched: "2027-02-05" },
    { owner: "old", firstSigned: "2025-05-01", switched: "2027-03-05" },
    { owner: "Quick", firstSigned: "2027-02-01", switched: "2027-03-18" }, // day 45
  ],
  reviews: [
    { date: "2027-01-04", role: "Business Development Manager" },
    { date: "2027-01-09", role: "Business Development Manager" },
    { date: "2027-02-09", role: "Portfolio Manager" },
  ],
};
const upload = { data, uploadedAt: "2027-03-20T00:00:00Z" };
const role = "business_development_manager";

describe("comebacks", () => {
  it("needs a counting reason within 60 days, unless the CEO decides otherwise", () => {
    const cancelled = { cancelled: "2027-03-06", reason: "Backed out before rented" };
    expect(isComeback(property(cancelled))).toBe(true); // day 60
    expect(isComeback(property({ ...cancelled, cancelled: "2027-03-07" }))).toBe(false);
    expect(isComeback(property({ ...cancelled, reason: "Owner sold the property" }))).toBe(false);
    expect(isComeback(property({ ...cancelled, decision: "No" }))).toBe(false);
  });
});

describe("a quarter from the tracker", () => {
  it("credits multi-family doors, takes comeback doors off and counts upgrades once per owner", () => {
    expect(trackerQuarter(data, "2027-01-01", "2027-03-31")).toMatchObject({ doors: 3, comebackDoors: 1, comebacks: 1, conversions: 1 });
  });

  it("says nothing about a quarter with no rows", () => {
    expect(trackerQuarter(data, "2027-04-01", "2027-06-30")).toBeNull();
  });

  it("groups one role's reviews by month", () => {
    expect([...trackerReviewsByMonth(data, "Business Development Manager", "2027-01-01", "2027-03-31")]).toEqual([["2027-01", 2]]);
  });
});

describe("precedence", () => {
  const doors = { role, kpiName: "New Doors Signed", entryMode: "pulled" as const };
  const typed = { id: 1, role, kpiName: "New Doors Signed", period: "2027-Q1", month: null, value: 30, doorsRemoved: 0, reason: "r", enteredBy: 1, enteredAt: "" };

  it("uses the tracker over the pulled number, and a typed figure over both", () => {
    const sheet = sheetFigure(doors, upload, "2027-Q1");
    expect(resolveKpiValue(doors, 9, [], sheet)).toMatchObject({ value: 3, pulledValue: 9 });
    expect(resolveKpiValue(doors, 9, [typed], sheet).value).toBe(30);
    expect(resolveKpiValue(doors, 9, [], sheetFigure(doors, upload, "2027-Q2")).value).toBe(9);
  });

  it("lets a typed month replace the tracker's month", () => {
    const reviews = { role, kpiName: "Google Reviews Generated", entryMode: "monthly" as const };
    const january = { ...typed, kpiName: reviews.kpiName, month: "2027-01", value: 5 };
    expect(resolveKpiValue(reviews, null, [january], sheetFigure(reviews, upload, "2027-Q1")).value).toBe(5);
  });
});

describe("a signing typed twice", () => {
  const sheet = (rows: Array<Record<string, string | number>>) => new Map(rows.map((row, i) => [i + 1, row]));
  const workbook = (properties: Array<Record<string, string | number>>) =>
    new Map([
      ["New Business", sheet([{ A: "Owner name", D: "Units", E: "Date agreement signed", H: "Date cancelled", I: "Cancel reason" }, ...properties])],
      ["Plan Upgrades", sheet([{ C: "Date Plus change signed" }])],
      ["Google Reviews", sheet([{ C: "Role that earned it" }])],
    ]);
  const signing = { A: "Owner A", B: "1 Main", D: 2, E: 46_492 };

  it("is counted once, keeps the cancellation and says so", () => {
    const cancelledCopy = { ...signing, H: 46_539, I: "Released by Limehouse (poor fit)" };
    const { data, warnings } = parseTracker(workbook([signing, cancelledCopy]));
    expect(data.properties).toHaveLength(1);
    expect(data.properties[0].cancelled).not.toBeNull();
    expect(warnings[0]).toContain("row 3 repeats row 2");
  });

  it("is left alone when the property was signed again on another date", () => {
    expect(parseTracker(workbook([signing, { ...signing, E: 46_600 }])).data.properties).toHaveLength(2);
  });
});

describe("reading a file", () => {
  it("refuses something that isn't a spreadsheet or isn't the tracker", () => {
    expect(() => readWorkbook(Buffer.from("not a zip at all, just words"))).toThrow(/Excel/);
    expect(() => parseTracker(new Map())).toThrow(/tracker/);
  });
});

