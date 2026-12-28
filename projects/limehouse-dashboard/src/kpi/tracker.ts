// The new business tracker spreadsheet (docs/templates) is the official record
// for the Business Development Manager. This reads its fill-in columns and
// recalculates everything here, so a stale or overwritten spreadsheet formula
// can't change what the dashboard reports. The rules mirror the spreadsheet's.
import type { Cell, SheetRows } from "../lib/xlsxRead.js";
import { doorsForUnits } from "./businessDevelopment.js";

const SWITCH_DAYS = 45; // a switch to Plus within this is not a conversion
const COMEBACK_DAYS = 60;
const COMEBACK_REASONS = new Set([
  "Owner cancelled management",
  "Backed out before rented",
  "Released by Limehouse (poor fit)",
]);

export interface TrackerProperty {
  owner: string;
  address: string;
  units: number;
  signed: string; // "YYYY-MM-DD"
  cancelled: string | null;
  reason: string;
  decision: string; // CEO's "Yes"/"No" overrule, or ""
}
export interface TrackerUpgrade {
  owner: string;
  firstSigned: string;
  switched: string;
}
export interface TrackerReview {
  date: string;
  role: string;
}
export interface TrackerData {
  properties: TrackerProperty[];
  upgrades: TrackerUpgrade[];
  reviews: TrackerReview[];
}

// Excel stores a date as days since 1899-12-30.
function toDate(cell: Cell | undefined): string | null {
  if (typeof cell !== "number" || cell < 36_526 || cell > 60_000) return null; // 2000 to 2064
  return new Date(Date.UTC(1899, 11, 30) + Math.floor(cell) * 86_400_000).toISOString().slice(0, 10);
}
const text = (cell: Cell | undefined) => (cell === undefined ? "" : String(cell).trim());
const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;

const HEADERS: Array<[sheet: string, column: string, heading: string]> = [
  ["New Business", "A", "Owner name"],
  ["New Business", "D", "Units"],
  ["New Business", "E", "Date agreement signed"],
  ["New Business", "H", "Date cancelled"],
  ["New Business", "I", "Cancel reason"],
  ["Plan Upgrades", "C", "Date Plus change signed"],
  ["Google Reviews", "C", "Role that earned it"],
];

// A row that can't be used is reported, never guessed at.
export function parseTracker(sheets: Map<string, SheetRows>): { data: TrackerData; warnings: string[] } {
  for (const [sheet, column, heading] of HEADERS) {
    if (text(sheets.get(sheet)?.get(1)?.[column]) !== heading) {
      throw new Error("This doesn't look like the Limehouse new business tracker.");
    }
  }
  const warnings: string[] = [];
  const data: TrackerData = { properties: [], upgrades: [], reviews: [] };
  const rows = (name: string) => [...sheets.get(name)!].filter(([n]) => n > 1).sort(([a], [b]) => a - b);
  const skip = (sheet: string, row: number, why: string) => warnings.push(`${sheet} row ${row}: ${why}, so it was left out.`);

  // Same owner, address and signing date is one signing typed twice.
  const seen = new Map<string, { row: number; property: TrackerProperty }>();
  for (const [n, c] of rows("New Business")) {
    const owner = text(c.A);
    if (!owner && c.E === undefined) continue;
    const signed = toDate(c.E);
    const units = Number(c.D);
    if (!owner) skip("New Business", n, "no owner name");
    else if (!signed) skip("New Business", n, "no signed date");
    else if (!(units >= 1)) skip("New Business", n, "no unit count");
    else {
      const cancelled = toDate(c.H);
      const reason = text(c.I);
      const decision = text(c.J);
      if (cancelled && !reason && !decision) warnings.push(`New Business row ${n}: cancelled with no reason, so it isn't counted as a comeback.`);
      const property = { owner, address: text(c.B), units, signed, cancelled, reason, decision };
      const key = `${owner}|${property.address}|${signed}`.toLowerCase();
      const first = property.address ? seen.get(key) : undefined;
      if (first) {
        // Counted once, keeping a cancellation typed on the repeat row.
        if (!first.property.cancelled && cancelled) Object.assign(first.property, { cancelled, reason, decision });
        warnings.push(`New Business row ${n} repeats row ${first.row} (same owner, address and date), so it was counted once. Clear row ${n} in your spreadsheet.`);
        continue;
      }
      seen.set(key, { row: n, property });
      data.properties.push(property);
    }
  }
  for (const [n, c] of rows("Plan Upgrades")) {
    const owner = text(c.A);
    if (!owner) continue;
    const firstSigned = toDate(c.B);
    const switched = toDate(c.C);
    if (!firstSigned || !switched) skip("Plan Upgrades", n, "a date is missing");
    else data.upgrades.push({ owner, firstSigned, switched });
  }
  for (const [n, c] of rows("Google Reviews")) {
    if (c.A === undefined && !text(c.C)) continue;
    const date = toDate(c.A);
    if (!date || !text(c.C)) skip("Google Reviews", n, "the date or role is missing");
    else data.reviews.push({ date, role: text(c.C) });
  }
  return { data, warnings };
}

export function isComeback(p: TrackerProperty): boolean {
  if (!p.cancelled) return false;
  if (p.decision) return p.decision === "Yes";
  return daysBetween(p.signed, p.cancelled) <= COMEBACK_DAYS && COMEBACK_REASONS.has(p.reason);
}

export interface TrackerQuarter {
  doorRows: Array<{ owner: string; address: string; signedDate: string; units: number; doors: number }>;
  comebackRows: Array<{ owner: string; address: string; cancelledDate: string; reason: string; doors: number }>;
  conversionRows: Array<{ owner: string; switchedDate: string }>;
  doors: number; // after taking comeback doors off
  comebackDoors: number;
  comebacks: number; // by owner
  conversions: number; // by owner
}

// Null when the spreadsheet has nothing dated in the quarter: it then says
// nothing about it, and the dashboard keeps using what it pulled itself.
export function trackerQuarter(data: TrackerData, from: string, to: string): TrackerQuarter | null {
  const within = (date: string | null) => date !== null && date >= from && date <= to;
  const signed = data.properties.filter((p) => within(p.signed));
  const cancelled = data.properties.filter((p) => within(p.cancelled));
  const upgraded = data.upgrades.filter((u) => within(u.switched));
  if (signed.length + cancelled.length + upgraded.length === 0) return null;

  const doorRows = signed
    .map((p) => ({ owner: p.owner, address: p.address, signedDate: p.signed, units: p.units, doors: doorsForUnits(p.units) }))
    .sort((a, b) => a.signedDate.localeCompare(b.signedDate));
  const comebackRows = cancelled.filter(isComeback).map((p) => ({
    owner: p.owner,
    address: p.address,
    cancelledDate: p.cancelled!,
    reason: p.reason || "CEO decision",
    doors: doorsForUnits(p.units),
  }));
  // One conversion per owner, ever: the first time they appear on the tab.
  const conversionRows = data.upgrades
    .filter((u, i) => data.upgrades.findIndex((v) => v.owner.toLowerCase() === u.owner.toLowerCase()) === i)
    .filter((u) => within(u.switched) && daysBetween(u.firstSigned, u.switched) > SWITCH_DAYS)
    .map((u) => ({ owner: u.owner, switchedDate: u.switched }));

  const comebackDoors = comebackRows.reduce((sum, r) => sum + r.doors, 0);
  return {
    doorRows,
    comebackRows,
    conversionRows,
    doors: Math.max(0, doorRows.reduce((sum, r) => sum + r.doors, 0) - comebackDoors),
    comebackDoors,
    comebacks: new Set(comebackRows.map((r) => r.owner.toLowerCase())).size,
    conversions: conversionRows.length,
  };
}

// Reviews per month for one role; a month with none is simply absent.
export function trackerReviewsByMonth(data: TrackerData, roleName: string, from: string, to: string): Map<string, number> {
  const months = new Map<string, number>();
  for (const r of data.reviews) {
    if (r.role !== roleName || r.date < from || r.date > to) continue;
    months.set(r.date.slice(0, 7), (months.get(r.date.slice(0, 7)) ?? 0) + 1);
  }
  return months;
}
