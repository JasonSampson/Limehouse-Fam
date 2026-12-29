// Portfolio Coordinator KPIs (from 2027-Q1). Pure calculations — fetching
// lives in src/jobs/portfolioCoordinatorSync.ts. Throughout, something whose
// time limit has passed without being done counts as late, so leaving work
// undone can't keep it out of a figure.
import { businessDayHoursBetween } from "./businessHours.js";

export const RESPONSE_LIMIT_HOURS = 24;
export const PROCESSING_LIMIT_HOURS = 48;
export const RENEWAL_NOTICE_DAYS = 90;

const round1 = (n: number) => Math.round(n * 10) / 10;
export const onTimePercent = (rows: Array<{ onTime: boolean }>): number | null =>
  rows.length === 0 ? null : round1((rows.filter((r) => r.onTime).length / rows.length) * 100);
const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

// ---- Applications -------------------------------------------------------------

export interface ApplicationTiming {
  name: string;
  receivedAt: string;
  completedAt: string | null; // when an incomplete application was completed
  awaitingCompletion: boolean; // still marked incomplete
  firstEmailAt: string | null;
  handedOffAt: string | null; // reached the Portfolio Manager for a decision
  stageName: string;
  stageStatus: string; // working | completed | canceled | backlog
  closedAt: string | null;
}

export interface ApplicationRow {
  name: string;
  startedAt: string;
  doneAt: string | null;
  hours: number;
  onTime: boolean;
  excluded?: boolean; // listed for the record, left out of the figure
}

export const averageHours = (rows: Array<{ hours: number; excluded?: boolean }>): number | null => {
  const counted = rows.filter((r) => !r.excluded);
  return counted.length === 0 ? null : round1(counted.reduce((sum, r) => sum + r.hours, 0) / counted.length);
};

export function responseRows(applications: ApplicationTiming[], now: string): ApplicationRow[] {
  return applications.flatMap((a) => {
    const hours = businessDayHoursBetween(a.receivedAt, a.firstEmailAt ?? now);
    if (!a.firstEmailAt) {
      // Withdrawn before a reply was due, or still within the limit.
      if (a.closedAt && businessDayHoursBetween(a.receivedAt, a.closedAt) <= RESPONSE_LIMIT_HOURS) return [];
      if (hours <= RESPONSE_LIMIT_HOURS) return [];
    }
    return [{
      name: a.name, startedAt: a.receivedAt, doneAt: a.firstEmailAt, hours: round1(hours),
      onTime: a.firstEmailAt !== null && hours <= RESPONSE_LIMIT_HOURS,
    }];
  }).sort(lateFirst);
}

export function processingRows(applications: ApplicationTiming[], now: string): ApplicationRow[] {
  return applications.flatMap((a) => {
    // An applicant who went quiet before the handoff doesn't count, but stays
    // on the list so each one can be seen.
    if (!a.handedOffAt && /unresponsive/i.test(a.stageName)) {
      const start = a.completedAt ?? a.receivedAt;
      const hours = round1(businessDayHoursBetween(start, a.closedAt ?? now));
      return [{ name: a.name, startedAt: start, doneAt: null, hours, onTime: false, excluded: true }];
    }
    // The clock starts once the application is complete.
    if (!a.handedOffAt && a.awaitingCompletion) return [];
    const start = a.completedAt ?? a.receivedAt;
    // Without a handoff the clock runs until the file was closed, so closing
    // one late doesn't erase the lateness; closed in time, it never counted.
    const hours = businessDayHoursBetween(start, a.handedOffAt ?? a.closedAt ?? now);
    if (!a.handedOffAt && hours <= PROCESSING_LIMIT_HOURS) return [];
    return [{
      name: a.name, startedAt: start, doneAt: a.handedOffAt, hours: round1(hours),
      onTime: a.handedOffAt !== null && hours <= PROCESSING_LIMIT_HOURS,
    }];
  }).sort(lateFirst);
}

// Late ones first, then on time, then any left out.
const lateFirst = (a: ApplicationRow, b: ApplicationRow) =>
  Number(!!a.excluded) - Number(!!b.excluded) || Number(a.onTime) - Number(b.onTime) || b.hours - a.hours;

// ---- Renewal offers -----------------------------------------------------------

export interface RenewalTiming {
  name: string;
  processDueDate: string; // LeadSimple's due date: the lease end or a week after
  unitLeaseEnd: string | null; // moves forward once the lease is renewed
  stageName: string;
  stageStatus: string;
  closedDate: string | null;
  offerSentDate: string | null;
}

export interface RenewalRow {
  name: string;
  leaseEnd: string;
  offerBy: string;
  offerSentDate: string | null;
  onTime: boolean;
}

const isMonthEnd = (date: string) => addDays(date, 1).endsWith("-01");

// The lease end this renewal is about. The process is due on it or about a week
// after. The unit's own date is right until the renewal moves it; a mid-month
// lease renewed for a year is that date a year earlier; otherwise leases end at
// a month end on or before the due date.
export function originalLeaseEnd(processDueDate: string, unitLeaseEnd: string | null): string {
  const fits = (date: string) => date >= addDays(processDueDate, -31) && date <= addDays(processDueDate, 3);
  if (unitLeaseEnd && fits(unitLeaseEnd)) return unitLeaseEnd;
  if (unitLeaseEnd && !isMonthEnd(unitLeaseEnd)) {
    const yearEarlier = `${Number(unitLeaseEnd.slice(0, 4)) - 1}${unitLeaseEnd.slice(4)}`;
    if (fits(yearEarlier)) return yearEarlier;
  }
  if (isMonthEnd(processDueDate)) return processDueDate;
  return addDays(`${processDueDate.slice(0, 7)}-01`, -1);
}

// Every renewal whose "offer by" date (lease end less 90 days) falls in the window.
export function renewalRows(renewals: RenewalTiming[], from: string, to: string, today: string): RenewalRow[] {
  return renewals.flatMap((r) => {
    const leaseEnd = originalLeaseEnd(r.processDueDate, r.unitLeaseEnd);
    const offerBy = addDays(leaseEnd, -RENEWAL_NOTICE_DAYS);
    if (offerBy < from || offerBy > to) return [];
    if (!r.offerSentDate) {
      // No offer is owed when the owner or tenant had already decided not to
      // renew. A decision recorded after the offer was due doesn't excuse it;
      // LeadSimple gives no date for some non-renewals, which are left out.
      const notRenewing = r.stageStatus === "canceled" || /non-renewal/i.test(r.stageName);
      if (notRenewing && (!r.closedDate || r.closedDate <= offerBy)) return [];
      if (offerBy >= today) return [];
    }
    return [{
      name: r.name, leaseEnd, offerBy, offerSentDate: r.offerSentDate,
      onTime: r.offerSentDate !== null && r.offerSentDate <= offerBy,
    }];
  }).sort((a, b) => Number(a.onTime) - Number(b.onTime) || a.offerBy.localeCompare(b.offerBy));
}

// ---- Tasks ----------------------------------------------------------------------

export interface TaskTiming {
  description: string;
  processName: string;
  dueDate: string;
  completedDate: string | null;
}

export interface TaskRow extends TaskTiming {
  onTime: boolean;
}

export function taskRows(tasks: TaskTiming[], from: string, to: string, today: string): TaskRow[] {
  return tasks
    .filter((t) => t.dueDate >= from && t.dueDate <= to && (t.completedDate !== null || t.dueDate < today))
    .map((t) => ({ ...t, onTime: t.completedDate !== null && t.completedDate <= t.dueDate }))
    .sort((a, b) => Number(a.onTime) - Number(b.onTime) || a.dueDate.localeCompare(b.dueDate));
}
