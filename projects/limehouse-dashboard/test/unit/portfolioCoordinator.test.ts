import { describe, it, expect } from "vitest";
import {
  responseRows,
  processingRows,
  renewalRows,
  taskRows,
  originalLeaseEnd,
  onTimePercent,
  averageHours,
  type ApplicationTiming,
  type RenewalTiming,
} from "../../src/kpi/portfolioCoordinator.js";
import { businessDayHoursBetween } from "../../src/kpi/businessHours.js";
import { sheetFigure } from "../../src/db/kpiRepository.js";

const application = (over: Partial<ApplicationTiming>): ApplicationTiming => ({
  name: "1 Test St",
  receivedAt: "2027-02-01T15:00:00Z", // Monday, 10am Eastern
  completedAt: null,
  awaitingCompletion: false,
  firstEmailAt: null,
  handedOffAt: null,
  stageName: "Background Check",
  stageStatus: "working",
  closedAt: null,
  ...over,
});

const renewal = (over: Partial<RenewalTiming>): RenewalTiming => ({
  name: "1 Test St",
  processDueDate: "2027-05-07",
  unitLeaseEnd: "2027-04-30",
  stageName: "Send Lease",
  stageStatus: "working",
  closedDate: null,
  offerSentDate: null,
  ...over,
});

describe("businessDayHoursBetween", () => {
  it("counts no weekend hours", () => {
    // Friday 5pm to Monday 5pm Eastern is 24 business-day hours.
    expect(businessDayHoursBetween("2027-02-05T22:00:00Z", "2027-02-08T22:00:00Z")).toBe(24);
  });
  it("counts no holiday hours", () => {
    // Presidents' Day is 2027-02-15: Friday noon to Tuesday noon is 24 hours.
    expect(businessDayHoursBetween("2027-02-12T17:00:00Z", "2027-02-16T17:00:00Z")).toBe(24);
  });
});

describe("applicant response", () => {
  it("is on time when a Friday application is emailed Monday", () => {
    const rows = responseRows(
      [application({ receivedAt: "2027-02-05T21:00:00Z", firstEmailAt: "2027-02-08T20:00:00Z" })],
      "2027-03-01T00:00:00Z"
    );
    expect(rows[0].onTime).toBe(true);
    expect(rows[0].hours).toBe(23);
  });
  it("counts an unanswered application as late once the limit passes, not before", () => {
    expect(responseRows([application({})], "2027-02-01T20:00:00Z")).toEqual([]);
    expect(responseRows([application({})], "2027-02-03T20:00:00Z")[0].onTime).toBe(false);
  });
  it("leaves out one withdrawn before a reply was due", () => {
    const rows = responseRows(
      [application({ stageStatus: "canceled", closedAt: "2027-02-01T18:00:00Z" })],
      "2027-03-01T00:00:00Z"
    );
    expect(rows).toEqual([]);
  });
});

describe("application processing", () => {
  it("starts from the day an incomplete application was completed", () => {
    const rows = processingRows(
      [application({ completedAt: "2027-02-02T15:00:00Z", handedOffAt: "2027-02-04T15:00:00Z" })],
      "2027-03-01T00:00:00Z"
    );
    expect(rows[0]).toMatchObject({ hours: 48, onTime: true });
  });
  it("includes one still waiting past 48 hours", () => {
    expect(processingRows([application({})], "2027-02-05T15:00:00Z")[0]).toMatchObject({ hours: 96, onTime: false });
  });
  it("keeps the lateness of one closed after the limit, and drops one closed within it", () => {
    const closed = (closedAt: string) =>
      processingRows([application({ stageStatus: "canceled", closedAt })], "2027-03-01T00:00:00Z");
    expect(closed("2027-02-05T15:00:00Z")[0]).toMatchObject({ hours: 96, onTime: false });
    expect(closed("2027-02-02T15:00:00Z")).toEqual([]);
  });
  it("lists an unresponsive applicant without counting them, unless already handed off", () => {
    const quiet = { stageName: "Applicant Unresponsive", stageStatus: "canceled", closedAt: "2027-02-10T15:00:00Z" };
    const rows = processingRows(
      [application(quiet), application({ handedOffAt: "2027-02-02T15:00:00Z" })],
      "2027-03-01T00:00:00Z"
    );
    expect(rows.map((r) => !!r.excluded)).toEqual([false, true]);
    expect(averageHours(rows)).toBe(24);
    const sentFirst = processingRows([application({ ...quiet, handedOffAt: "2027-02-02T15:00:00Z" })], "2027-03-01T00:00:00Z");
    expect(sentFirst[0].excluded).toBeUndefined();
  });
  it("doesn't start the clock while the application is still incomplete", () => {
    expect(processingRows([application({ awaitingCompletion: true })], "2027-03-01T00:00:00Z")).toEqual([]);
  });
  it("averages the hours", () => {
    expect(averageHours([{ hours: 10 }, { hours: 21 }])).toBe(15.5);
    expect(averageHours([])).toBeNull();
  });
});

describe("renewal offers", () => {
  it("finds the original lease end before and after the unit's date moves", () => {
    expect(originalLeaseEnd("2027-05-07", "2027-04-30")).toBe("2027-04-30");
    expect(originalLeaseEnd("2027-05-07", "2028-04-30")).toBe("2027-04-30");
    expect(originalLeaseEnd("2027-03-31", "2028-03-31")).toBe("2027-03-31");
    expect(originalLeaseEnd("2027-04-29", "2027-04-30")).toBe("2027-04-30");
    expect(originalLeaseEnd("2027-05-22", "2028-05-15")).toBe("2027-05-15");
  });
  it("needs the offer 90 days ahead: 89 is late", () => {
    // 90 days before 2027-04-30 is 2027-01-30.
    const [sentOnTime] = renewalRows([renewal({ offerSentDate: "2027-01-30" })], "2027-01-01", "2027-03-31", "2027-03-31");
    const [late] = renewalRows([renewal({ offerSentDate: "2027-01-31" })], "2027-01-01", "2027-03-31", "2027-03-31");
    expect(sentOnTime.onTime).toBe(true);
    expect(late.onTime).toBe(false);
  });
  it("counts a never-sent offer once its day has passed, unless no one is renewing", () => {
    const run = (over: Partial<RenewalTiming>, today: string) =>
      renewalRows([renewal(over)], "2027-01-01", "2027-03-31", today);
    expect(run({}, "2027-01-30")).toEqual([]);
    expect(run({}, "2027-01-31")[0].onTime).toBe(false);
    expect(run({ stageName: "Tenant Non-Renewal" }, "2027-02-15")).toEqual([]);
    expect(run({ stageStatus: "canceled", closedDate: "2027-01-10" }, "2027-02-15")).toEqual([]);
    // Closing it after the offer was due doesn't erase the miss.
    expect(run({ stageStatus: "canceled", closedDate: "2027-02-10" }, "2027-02-15")[0].onTime).toBe(false);
  });
});

describe("tasks", () => {
  const task = (dueDate: string, completedDate: string | null) => ({
    description: "Task",
    processName: "standalone",
    dueDate,
    completedDate,
  });
  it("counts an overdue open task as late and ignores one not yet due", () => {
    const rows = taskRows(
      [task("2027-02-01", "2027-02-01"), task("2027-02-01", null), task("2027-02-10", null)],
      "2027-01-01",
      "2027-03-31",
      "2027-02-05"
    );
    expect(rows).toHaveLength(2);
    expect(onTimePercent(rows)).toBe(50);
  });
});

describe("Google reviews from the tracker spreadsheet", () => {
  const def = { role: "portfolio_assistant", kpiName: "Google Reviews Generated", entryMode: "monthly" as const };
  const data = {
    properties: [],
    upgrades: [],
    reviews: [
      { date: "2027-01-12", role: "Portfolio Coordinator" },
      { date: "2027-01-20", role: "Portfolio Coordinator" },
      { date: "2027-03-02", role: "Business Development Manager" },
    ],
  };
  const figure = (uploadedAt: string) => sheetFigure(def, { data, uploadedAt }, "2027-Q1");

  it("counts this role's reviews, with 0 for a finished month that has none", () => {
    expect(figure("2027-03-20T12:00:00Z")).toMatchObject({
      value: 2,
      months: [{ month: "2027-01", value: 2 }, { month: "2027-02", value: 0 }],
    });
  });
  it("says nothing about a month still running when it was uploaded", () => {
    expect(figure("2027-01-05T12:00:00Z")).toMatchObject({ months: [{ month: "2027-01", value: 2 }] });
  });
});
