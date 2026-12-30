import { describe, it, expect } from "vitest";
import {
  showingRows,
  readInquiry,
  replyBy,
  isSettled,
  inquiryRows,
  needsFinalRead,
  isInspectionTask,
  isResidentInspectOrder,
  type Showing,
} from "../../src/kpi/portfolioAssociate.js";
import { onTimePercent } from "../../src/kpi/portfolioCoordinator.js";

const showing = (over: Partial<Showing>): Showing => ({
  property_address: "1 Test Street",
  status: "Showing Complete",
  created_at: "2027-01-04T15:00:00Z",
  planned_date_time: "2027-01-06T15:00:00Z",
  showing_agent: "Sam Tester ",
  showing_method: "Accompanied",
  canceled_by: null,
  cancellation_reason: null,
  ...over,
});
const rowsFor = (list: Showing[]) => showingRows(list, "Sam Tester", "2027-01-01", "2027-03-31", "2027-02-01T12:00:00Z");

describe("showings completed as scheduled", () => {
  const at = (hour: number) => `2027-01-06T${String(hour).padStart(2, "0")}:00:00Z`;
  const cancelled = (by: string, hour: number) =>
    showing({ status: "Showing Canceled", canceled_by: by, planned_date_time: at(hour) });

  it("counts completed showings against the ones the associate cancelled", () => {
    const rows = rowsFor([
      showing({ planned_date_time: at(14) }),
      cancelled("Sam Tester", 15),
      cancelled("Prospect", 16),
      cancelled("Pat Other", 17),
      showing({ status: "Missed Showing", planned_date_time: at(18) }),
    ]);
    expect(rows).toHaveLength(5);
    expect(rows.filter((r) => r.excluded)).toHaveLength(3);
    expect(onTimePercent(rows.filter((r) => !r.excluded))).toBe(50);
  });

  it("counts one property at one time once, and another time separately", () => {
    const rows = rowsFor([
      cancelled("Sam Tester", 16),
      cancelled("Sam Tester", 16),
      cancelled("Sam Tester", 16),
      cancelled("Sam Tester", 21),
    ]);
    expect(rows.map((r) => r.renters)).toEqual([3, 1]);
  });

  it("treats a shared showing as completed if anyone was shown round", () => {
    const rows = rowsFor([cancelled("Sam Tester", 16), showing({ planned_date_time: at(16) })]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ onTime: true, outcome: "completed", renters: 2 });
    expect(rows[0].excluded).toBeUndefined();
  });

  it("leaves out other agents, self-guided showings, ones still to come and other quarters", () => {
    expect(
      rowsFor([
        showing({ showing_agent: "Pat Other" }),
        showing({ showing_agent: null }),
        showing({ showing_method: "Self Guided agent" }),
        showing({ status: "Showing Scheduled", planned_date_time: "2027-02-10T15:00:00Z" }),
        showing({ planned_date_time: "2026-12-30T15:00:00Z" }),
      ])
    ).toEqual([]);
  });
});

describe("inquiry response", () => {
  const inbound = { direction: "inbound", created_at: "2027-01-08T20:00:00Z" }; // a Friday

  it("ignores automatic messages and takes the first reply from a person", () => {
    const contact = readInquiry(
      [
        inbound,
        { direction: "outbound", created_at: "2027-01-08T20:00:05Z", sender_user_id: null },
        { direction: "outbound", created_at: "2027-01-11T15:00:00Z", sender_user_id: "u1" },
      ],
      []
    );
    expect(contact).toEqual({ firstContactAt: inbound.created_at, repliedAt: "2027-01-11T15:00:00Z" });
  });

  it("counts a call a person picked up as answered, but not one the AI took", () => {
    const call = { direction: "inbound", created_at: "2027-01-08T20:00:00Z", call_status: "completed" };
    expect(readInquiry([], [call]).repliedAt).toBe(call.created_at);
    expect(readInquiry([], [{ ...call, ai_conversation_id: "a1" }]).repliedAt).toBeNull();
    expect(readInquiry([], [{ ...call, call_status: "no-answer" }]).repliedAt).toBeNull();
  });

  it("has nothing to time when the renter never wrote or called", () => {
    expect(readInquiry([{ direction: "outbound", created_at: "2027-01-08T20:00:00Z" }], [])).toEqual({
      firstContactAt: null,
      repliedAt: null,
    });
  });

  it("gives until the end of the next business day", () => {
    expect(replyBy("2027-01-08T20:00:00Z")).toBe("2027-01-11"); // Friday → Monday
    expect(replyBy("2027-01-09T15:00:00Z")).toBe("2027-01-11"); // Saturday → Monday
    expect(replyBy("2027-01-15T20:00:00Z")).toBe("2027-01-19"); // over a federal holiday Monday
  });

  const check = {
    prospectId: 1,
    createdAt: inbound.created_at,
    firstContactAt: inbound.created_at,
    repliedAt: null as string | null,
    checkedAt: "2027-01-11T20:00:00Z", // the afternoon the reply is due
  };

  it("counts an unanswered inquiry only when it was read after the time ran out", () => {
    expect(inquiryRows([check])).toEqual([]);
    expect(needsFinalRead(check, "2027-01-11")).toBe(false);
    expect(needsFinalRead(check, "2027-01-12")).toBe(true);
    const readAfter = { ...check, checkedAt: "2027-01-12T15:00:00Z" };
    expect(inquiryRows([readAfter])[0].onTime).toBe(false);
    expect(needsFinalRead(readAfter, "2027-01-13")).toBe(false);
    expect(inquiryRows([{ ...check, repliedAt: "2027-01-12T04:00:00Z" }])[0].onTime).toBe(true); // 11pm Eastern Monday
  });

  it("leaves out someone who first writes more than two weeks after inquiring", () => {
    expect(inquiryRows([{ ...check, createdAt: "2026-12-01T15:00:00Z", repliedAt: "2027-01-08T21:00:00Z" }])).toEqual([]);
  });

  it("does not take a voicemail as an answered call", () => {
    const call = { direction: "inbound", created_at: "2027-01-08T20:00:00Z", call_status: "completed" };
    expect(readInquiry([], [{ ...call, recordings: ["r1"] }]).repliedAt).toBeNull();
    expect(readInquiry([], [{ ...call, recordings: [] }]).repliedAt).toBe(call.created_at);
  });

  it("keeps looking until the result can't change", () => {
    const quiet = { firstContactAt: null, repliedAt: null };
    expect(isSettled(quiet, "2027-01-04T15:00:00Z", "2027-01-10")).toBe(false);
    expect(isSettled(quiet, "2027-01-04T15:00:00Z", "2027-01-19")).toBe(true);
    const waiting = { firstContactAt: inbound.created_at, repliedAt: null };
    expect(isSettled(waiting, "2027-01-08T15:00:00Z", "2027-01-11")).toBe(false);
    expect(isSettled(waiting, "2027-01-08T15:00:00Z", "2027-01-12")).toBe(true);
  });
});

describe("inspection tasks", () => {
  const task = (description: string, processName: string | null, skipped = false) => ({
    description,
    skipped,
    process: processName ? { name: processName } : null,
  });
  const moveIn = "06 Move In Process for 1 Test Street";
  const onboarding = "BSG Property Onboarding for 1 Test Street";

  it("picks the move-in walk-through and onboarding inspections only", () => {
    expect(isInspectionTask(task("Perform Final Zinpector Move In Inspection/Walk-through", moveIn))).toBe(true);
    expect(isInspectionTask(task("Inherited tenant inspection", onboarding))).toBe(true);
    expect(isInspectionTask(task("Add Property to zInspector", onboarding))).toBe(false);
    expect(isInspectionTask(task("Schedule Move In Date & Inspection", moveIn))).toBe(false);
    expect(isInspectionTask(task("Tenant self-inspection complete?", moveIn))).toBe(false);
    expect(isInspectionTask(task("Onboarding inspection", null))).toBe(false);
    expect(isInspectionTask(task("Perform Final Move In Inspection", moveIn, true))).toBe(false);
  });

  it("picks Resident Inspect orders but not report follow-ups", () => {
    expect(isResidentInspectOrder(task("6 Month Inspection - Resident Inspect", moveIn))).toBe(true);
    expect(isResidentInspectOrder(task("1 Test Street - Resident Inspect report done?", null))).toBe(false);
  });
});
