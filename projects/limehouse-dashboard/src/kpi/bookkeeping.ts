// Bookkeeping Coordinator KPIs (from 2027-Q1). Pure calculations — fetching
// and recording live in src/jobs/bookkeepingSync.ts.
import { isBusinessDay, nextBusinessDayOnOrAfter } from "./businessHours.js";

const percent = (good: number, total: number) => (total === 0 ? null : Math.round((good / total) * 1000) / 10);
const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;

// ---- Reconciliation -------------------------------------------------------

export interface ReconciliationCheck {
  date: string; // business day the check was made
  accountName: string;
  reconciledThrough: string | null;
  isCurrent: boolean;
}

// Share of recorded days on which every account was current. Today only
// counts once it is good, so a morning check can't score the day as missed.
export function reconciliationShare(checks: ReconciliationCheck[], from: string, to: string, today: string): number | null {
  const days = new Map<string, boolean>();
  for (const c of checks) {
    if (c.date < from || c.date > to || !isBusinessDay(c.date)) continue;
    days.set(c.date, (days.get(c.date) ?? true) && c.isCurrent);
  }
  if (days.get(today) === false) days.delete(today);
  return percent([...days.values()].filter(Boolean).length, days.size);
}

// ---- Invoices ---------------------------------------------------------------

export const INVOICE_GRACE_DAYS = 7;

export interface BillTiming {
  vendorId: number | null;
  billDate: string;
  dueDate: string;
  paidDate: string | null;
}

export interface InvoiceRow extends BillTiming {
  onTime: boolean;
  daysAfterDue: number;
}

// Every bill whose deadline (due date + 7) fell inside the window, paid or
// not, so leaving a bill unpaid can't keep it out of the figure.
export function invoiceRows(bills: BillTiming[], from: string, to: string, today: string): InvoiceRow[] {
  return bills
    .filter((b) => {
      const deadline = addDays(b.dueDate, INVOICE_GRACE_DAYS);
      // An unpaid bill isn't late until its last day has passed.
      if (b.paidDate === null && deadline >= today) return false;
      return deadline >= from && deadline <= to;
    })
    .map((b) => ({
      ...b,
      onTime: b.paidDate !== null && b.paidDate <= addDays(b.dueDate, INVOICE_GRACE_DAYS),
      daysAfterDue: daysBetween(b.dueDate, b.paidDate ?? to),
    }))
    .sort((a, b) => Number(a.onTime) - Number(b.onTime) || b.daysAfterDue - a.daysAfterDue);
}

export const invoicePercent = (rows: InvoiceRow[]) => percent(rows.filter((r) => r.onTime).length, rows.length);

// ---- Owner payouts ------------------------------------------------------------

export interface OwnerPayout {
  date: string;
  propertyId: number;
  amount: number;
  reversed: boolean;
}

export interface PayoutRow extends OwnerPayout {
  round: "first" | "second" | "late" | "reversed";
  onTime: boolean;
  excused?: string; // the recorded reason; left out of the figure
}

// Owners are due on the 12th (next business day around weekends and holidays),
// or later when it takes longer to get 5 business days after the 5th.
export function firstRoundDue(month: string): string {
  let fifth = `${month}-05`;
  for (let counted = 0; counted < 5; counted += 1) fifth = nextBusinessDayOnOrAfter(addDays(fifth, 1));
  const twelfth = nextBusinessDayOnOrAfter(`${month}-12`);
  return fifth > twelfth ? fifth : twelfth;
}

// First round: by the date above. Second round (rent that arrived after the
// first): by the 20th, or the next business day. Later is late. A reversal
// marks the payout it undoes as failed.
export function payoutRows(
  payouts: OwnerPayout[],
  from: string,
  to: string,
  excuses: Array<{ date: string; reason: string }> = []
): PayoutRow[] {
  const rows: PayoutRow[] = [];
  const inWindow = payouts.filter((p) => p.date >= from && p.date <= to);
  for (const p of inWindow.filter((x) => !x.reversed).sort((a, b) => a.date.localeCompare(b.date))) {
    const month = p.date.slice(0, 7);
    const round =
      p.date <= firstRoundDue(month)
        ? "first"
        : p.date <= nextBusinessDayOnOrAfter(`${month}-20`)
          ? "second"
          : "late";
    rows.push({ ...p, round, onTime: round !== "late" });
  }
  for (const reversal of inWindow.filter((x) => x.reversed)) {
    const undone = [...rows]
      .reverse()
      .find(
        (r) =>
          r.round !== "reversed" &&
          r.propertyId === reversal.propertyId &&
          Math.abs(r.amount) === Math.abs(reversal.amount) &&
          r.date <= reversal.date
      );
    if (undone) Object.assign(undone, { round: "reversed", onTime: false });
    else rows.push({ ...reversal, round: "reversed", onTime: false });
  }
  // Only a payout that would count against the figure can be excused.
  const reasons = new Map(excuses.map((e) => [e.date, e.reason]));
  for (const row of rows) if (!row.onTime && reasons.has(row.date)) row.excused = reasons.get(row.date);
  return rows.sort((a, b) => Number(a.onTime) - Number(b.onTime) || a.date.localeCompare(b.date));
}

export function payoutPercent(rows: PayoutRow[]): number | null {
  const counted = rows.filter((r) => !r.excused);
  return percent(counted.filter((r) => r.onTime).length, counted.length);
}
