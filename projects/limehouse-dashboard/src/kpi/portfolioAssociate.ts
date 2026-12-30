// Portfolio Associate KPIs (from 2027-Q1). Pure calculations — fetching lives
// in src/jobs/portfolioAssociateSync.ts.
import { nyDateOnly, nextBusinessDayOnOrAfter } from "./businessHours.js";

const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const same = (a: string | null | undefined, b: string) => (a ?? "").trim().toLowerCase() === b.trim().toLowerCase();

// ---- Showings -------------------------------------------------------------------

export interface Showing {
  property_address: string | null;
  status: string | null;
  created_at: string;
  planned_date_time: string | null;
  showing_agent: string | null;
  showing_method?: string | null;
  canceled_by?: string | null;
  cancellation_reason: string | null;
}

export interface ShowingRow {
  address: string;
  scheduledFor: string;
  renters: number; // booked for this property at this time
  outcome: string;
  reason: string;
  onTime: boolean; // completed as scheduled
  excluded?: boolean; // listed for the record, left out of the figure
}

// Renters booked at one property for one time are a single showing: completed if
// any of them was shown round, otherwise cancelled by the associate if they
// cancelled any of them.
function oneEachPropertyAndTime(rows: ShowingRow[]): ShowingRow[] {
  const rank = (r: ShowingRow) => (r.onTime ? 0 : r.excluded ? 2 : 1);
  const slots = new Map<string, ShowingRow[]>();
  rows.forEach((r, i) => {
    // Without an address there's no telling whether two are the same showing.
    const where = r.address === "—" ? `row ${i}` : r.address.trim().toLowerCase();
    const key = `${where} ${Date.parse(r.scheduledFor)}`;
    slots.set(key, [...(slots.get(key) ?? []), r]);
  });
  return [...slots.values()].map((slot) => ({ ...[...slot].sort((a, b) => rank(a) - rank(b))[0], renters: slot.length }));
}

// The associate's own accompanied showings scheduled in the window. Only a
// completed one and one they cancelled themselves count: a renter cancelling
// or not turning up says nothing about the associate.
export function showingRows(showings: Showing[], agentName: string, from: string, to: string, now: string): ShowingRow[] {
  const bookings: ShowingRow[] = showings.flatMap((s) => {
    if (!same(s.showing_agent, agentName) || /self/i.test(s.showing_method ?? "")) return [];
    const scheduledFor = s.planned_date_time ?? s.created_at;
    const day = nyDateOnly(scheduledFor);
    if (day < from || day > to) return [];
    const status = s.status ?? "";
    const completed = /complet/i.test(status);
    const canceled = /cancel/i.test(status);
    // Still to come: nothing to judge yet.
    if (!completed && !canceled && Date.parse(scheduledFor) > Date.parse(now)) return [];
    const theirCancel = canceled && same(s.canceled_by, agentName);
    const outcome = completed
      ? "completed"
      : canceled
        ? theirCancel
          ? "cancelled by associate"
          : `cancelled by ${s.canceled_by && /prospect/i.test(s.canceled_by) ? "renter" : "someone else"}`
        : /missed/i.test(status)
          ? "renter no-show"
          : "not updated in RentEngine";
    return [{
      address: s.property_address ?? "—",
      scheduledFor,
      renters: 1,
      outcome,
      reason: s.cancellation_reason ?? "",
      onTime: completed,
      ...(!completed && !theirCancel ? { excluded: true } : {}),
    }];
  });
  return oneEachPropertyAndTime(bookings).sort((a, b) =>
    Number(!!a.excluded) - Number(!!b.excluded) || Number(a.onTime) - Number(b.onTime) || a.scheduledFor.localeCompare(b.scheduledFor));
}

// ---- Inquiries ------------------------------------------------------------------

export interface InquiryMessage {
  direction?: string | null;
  created_at?: string;
  sender_user_id?: string | number | null; // set only when a person typed it
}

export interface InquiryCall {
  direction?: string | null;
  created_at?: string;
  call_status?: string | null;
  ai_conversation_id?: string | number | null;
  recordings?: unknown;
}

const hasRecording = (c: InquiryCall) => (Array.isArray(c.recordings) ? c.recordings.length > 0 : !!c.recordings);

export interface InquiryContact {
  firstContactAt: string | null; // the renter first writing or calling
  repliedAt: string | null; // the first answer from a person after that
}

const sorted = (values: string[]) => [...values].sort((a, b) => Date.parse(a) - Date.parse(b));

// RentEngine answers almost every inquiry automatically, so only a person's
// message, a call a person made, or a call a person picked up counts.
export function readInquiry(messages: InquiryMessage[], calls: InquiryCall[]): InquiryContact {
  const at = (rows: Array<{ created_at?: string }>) => rows.flatMap((r) => (r.created_at ? [r.created_at] : []));
  // Answered calls carry no recording; voicemails do.
  const answered = calls.filter(
    (c) => c.direction === "inbound" && c.call_status === "completed" && !c.ai_conversation_id && !hasRecording(c)
  );
  const firstContactAt = sorted([
    ...at(messages.filter((m) => m.direction === "inbound")),
    ...at(calls.filter((c) => c.direction === "inbound")),
  ])[0] ?? null;
  if (!firstContactAt) return { firstContactAt: null, repliedAt: null };
  const replies = sorted([
    ...at(messages.filter((m) => m.direction === "outbound" && m.sender_user_id)),
    ...at(calls.filter((c) => c.direction === "outbound" && !c.ai_conversation_id)),
    ...at(answered),
  ]);
  return { firstContactAt, repliedAt: replies.find((t) => Date.parse(t) >= Date.parse(firstContactAt)) ?? null };
}

// The last day a reply is on time: the next business day after they wrote.
export const replyBy = (contactAt: string): string => nextBusinessDayOnOrAfter(addDays(nyDateOnly(contactAt), 1));

// Someone who never writes or calls is looked at again for this long.
export const QUIET_DAYS = 14;

// Whether later messages could still change this inquiry's result.
export function isSettled(contact: InquiryContact, createdAt: string, today: string): boolean {
  if (contact.firstContactAt) return contact.repliedAt !== null || replyBy(contact.firstContactAt) < today;
  return addDays(nyDateOnly(createdAt), QUIET_DAYS) < today;
}

export interface InquiryCheck extends InquiryContact {
  prospectId: number;
  createdAt: string; // when they inquired
  checkedAt: string; // when RentEngine was last read
}

// Its time to answer ran out after it was last read, so it needs reading again
// before it can be judged.
export const needsFinalRead = (c: Pick<InquiryCheck, "firstContactAt" | "repliedAt" | "checkedAt">, today: string): boolean => {
  if (!c.firstContactAt || c.repliedAt) return false;
  const due = replyBy(c.firstContactAt);
  return due < today && nyDateOnly(c.checkedAt) <= due;
};

export interface InquiryRow {
  prospectId: number;
  contactedAt: string;
  repliedAt: string | null;
  replyBy: string;
  onTime: boolean;
}

// One row per inquiry from someone who wrote or called, once it has been
// answered, or read after the time to answer ran out.
export function inquiryRows(checks: InquiryCheck[]): InquiryRow[] {
  return checks.flatMap((c) => {
    if (!c.firstContactAt || nyDateOnly(c.firstContactAt) > addDays(nyDateOnly(c.createdAt), QUIET_DAYS)) return [];
    const due = replyBy(c.firstContactAt);
    if (!c.repliedAt && nyDateOnly(c.checkedAt) <= due) return [];
    return [{
      prospectId: c.prospectId,
      contactedAt: c.firstContactAt,
      repliedAt: c.repliedAt,
      replyBy: due,
      onTime: c.repliedAt !== null && nyDateOnly(c.repliedAt) <= due,
    }];
  }).sort((a, b) => Number(a.onTime) - Number(b.onTime) || a.contactedAt.localeCompare(b.contactedAt));
}

// ---- Inspection tasks -----------------------------------------------------------

interface InspectionTask {
  description: string | null;
  skipped: boolean;
  process: { name: string } | null;
}

// These rely on the task names used in LeadSimple.
export function isInspectionTask(t: InspectionTask): boolean {
  const text = t.description ?? "";
  const process = t.process?.name ?? "";
  if (t.skipped || /resident inspect/i.test(text)) return false;
  return (
    (/move in process/i.test(process) && /move.?in inspection/i.test(text)) ||
    (/property onboarding/i.test(process) && /inspection/i.test(text))
  );
}

export const isResidentInspectOrder = (t: InspectionTask): boolean =>
  !t.skipped && /resident inspect/i.test(t.description ?? "") && !/report/i.test(t.description ?? "");
