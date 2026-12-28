// Business Development Manager KPIs (from 2027-Q1). Pure calculations — the
// fetching lives in src/jobs/businessDevelopmentSync.ts.
import { businessHoursBetween, nyDateOnly } from "./businessHours.js";
import type { OwnerGroup } from "./owners.js";

// A lead in LeadSimple's "10 Prospective Owners" pipeline. Every new owner
// lead and referral goes to this role, so the whole pipeline is theirs.
export interface OwnerLead {
  id: string;
  name: string;
  created_at: string;
  last_assigned_at: string | null;
  first_contacted_at: string | null;
  closed_at: string | null;
  num_units: number | null;
  stage: { name: string; status: string };
  properties: Array<{ address: string | null; unit_count: number | null }>;
}

// Multi-family credit, per the compensation plan.
export function doorsForUnits(units: number | null): number {
  if (units !== null && units >= 10) return 6;
  if (units !== null && units >= 5) return 4;
  if (units !== null && units >= 2) return 2;
  return 1;
}

export interface NewDoorRow {
  leadName: string;
  signedDate: string;
  units: number;
  doors: number;
}

export function newDoorRows(leads: OwnerLead[], from: string, to: string): NewDoorRow[] {
  return leads
    .filter((l) => l.stage.status === "won" && l.closed_at !== null)
    .map((l) => {
      // A single property with no unit count still gets the lead's own count.
      const perProperty =
        l.properties.length > 1
          ? l.properties.map((p) => p.unit_count)
          : [l.properties[0]?.unit_count ?? l.num_units];
      return {
        leadName: l.name,
        signedDate: nyDateOnly(l.closed_at!),
        units: perProperty.reduce<number>((sum, u) => sum + Math.max(1, u ?? 1), 0),
        doors: perProperty.reduce<number>((sum, u) => sum + doorsForUnits(u), 0),
      };
    })
    .filter((r) => r.signedDate >= from && r.signedDate <= to)
    .sort((a, b) => a.signedDate.localeCompare(b.signedDate));
}

export function countNewDoors(rows: NewDoorRow[]): number {
  return rows.reduce((sum, r) => sum + r.doors, 0);
}

export interface LeadResponseRow {
  leadName: string;
  assignedAt: string;
  firstContactedAt: string | null;
  hours: number;
}

// Business hours from assignment to first contact, for leads that arrived in
// the window. A lead nobody has contacted keeps counting until now (or until
// it was closed), so ignoring a lead can't improve the average.
export function leadResponseRows(leads: OwnerLead[], from: string, to: string, now: Date = new Date()): LeadResponseRow[] {
  return leads
    .filter((l) => {
      const created = nyDateOnly(l.created_at);
      return l.stage.status !== "invalid" && created >= from && created <= to;
    })
    .map((l) => {
      // A later reassignment overwrites last_assigned_at; when that lands
      // after first contact, the arrival time is the honest start.
      const assigned = l.last_assigned_at;
      const usable = assigned !== null && (l.first_contacted_at === null || assigned <= l.first_contacted_at);
      const assignedAt = usable ? assigned : l.created_at;
      const end = l.first_contacted_at ?? l.closed_at ?? now.toISOString();
      return {
        leadName: l.name,
        assignedAt,
        firstContactedAt: l.first_contacted_at,
        hours: Math.round(businessHoursBetween(assignedAt, end) * 100) / 100,
      };
    })
    .sort((a, b) => b.hours - a.hours);
}

export function averageResponseHours(rows: LeadResponseRow[]): number | null {
  if (rows.length === 0) return null;
  return Math.round((rows.reduce((sum, r) => sum + r.hours, 0) / rows.length) * 100) / 100;
}

export interface PlanFeeEntry {
  propertyId: number;
  date: string; // "YYYY-MM-DD"
  plan: "plan" | "plus";
}

export interface PlanConversionRow {
  owner: string;
  propertyIds: string[];
  firstPlusDate: string;
}

// A new client who picks Plan and switches to Plus within 45 days is not a
// conversion (ruled 2026-12-28): it is a door brought on as Plus. The only
// dates available are the monthly fee charges, so the gap is measured from the
// first Plan fee to the first Plus fee.
export const QUICK_SWITCH_DAYS = 45;

// An owner converted in the window when their first-ever Plus management fee
// (within the entries given — pass at least a year of history) falls inside
// it and they were paying the Plan fee before that. Counted once per owner,
// however many doors; someone who signed straight onto Plus has no earlier
// Plan fee and is not a conversion.
export function planConversionRows(
  owners: OwnerGroup[],
  entries: PlanFeeEntry[],
  from: string,
  to: string
): PlanConversionRow[] {
  const rows: PlanConversionRow[] = [];
  for (const owner of owners) {
    const ids = new Set(owner.propertyIds);
    const mine = entries.filter((e) => ids.has(String(e.propertyId)));
    const plus = mine.filter((e) => e.plan === "plus").sort((a, b) => a.date.localeCompare(b.date));
    if (plus.length === 0) continue;
    const firstPlusDate = plus[0].date.slice(0, 10);
    if (firstPlusDate < from || firstPlusDate > to) continue;
    const latestQualifying = new Date(Date.parse(firstPlusDate) - QUICK_SWITCH_DAYS * 86_400_000).toISOString().slice(0, 10);
    if (!mine.some((e) => e.plan === "plan" && e.date.slice(0, 10) < latestQualifying)) continue;
    rows.push({
      owner: owner.names.join(" / "),
      propertyIds: [...new Set(plus.map((e) => String(e.propertyId)))],
      firstPlusDate,
    });
  }
  return rows.sort((a, b) => a.firstPlusDate.localeCompare(b.firstPlusDate));
}
