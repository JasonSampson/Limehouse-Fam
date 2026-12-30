import type { BuildiumLease, BuildiumOwner, BuildiumProperty, LeaseBalance } from "../buildium/client.js";
import type { LeadSimpleProcess } from "../leadsimple/client.js";
import { estimatePropertyLossDates } from "./churn.js";
import { OWNER_DATES } from "./ownerDates.js";
import { findTerminatingCandidates } from "./terminatedProperties.js";
import { nyDateOnly } from "./businessHours.js";
import { roundCurrency, roundPercent } from "../lib/rounding.js";

const daysApart = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

export const yearBefore = (date: string) => `${Number(date.slice(0, 4)) - 1}${date.slice(4)}`;

// ---------------------------------------------------------------------------
// Occupancy. Buildium can still show an active lease on a property that is no
// longer active, which must not count.
export function leasesOnUnits(leases: BuildiumLease[], units: Array<{ Id: number }>): BuildiumLease[] {
  const ids = new Set(units.map((u) => u.Id));
  return leases.filter((l) => ids.has(l.UnitId));
}

// ---------------------------------------------------------------------------
// Delinquency: this month's charges still unpaid on the 30th.

// The 30th, or the last day of February.
export function measureDate(month: string): string {
  const [year, m] = month.split("-").map(Number);
  const day = m === 2 ? new Date(Date.UTC(year, 2, 0)).getUTCDate() : 30;
  return `${month}-${String(day).padStart(2, "0")}`;
}

// Buildium only knows today's balances, so a month can only be recorded from
// its measure date to the end of that month. Each reading on the day itself
// replaces the one before, so the last one that day stands; a later day only
// fills a month that was missed.
export function monthEndCapture(today: string): { monthEnd: string; replace: boolean } | null {
  const monthEnd = measureDate(today.slice(0, 7));
  return today >= monthEnd ? { monthEnd, replace: today === monthEnd } : null;
}

// Measure dates in the range that have passed with nothing recorded.
export function missedMonths(from: string, to: string, today: string, recorded: string[]): string[] {
  const missed: string[] = [];
  let [year, month] = from.split("-").map(Number);
  for (;;) {
    const date = measureDate(`${year}-${String(month).padStart(2, "0")}`);
    if (date > to || date >= today) return missed;
    if (!recorded.includes(date)) missed.push(date);
    month += 1;
    if (month > 12) [year, month] = [year + 1, 1];
  }
}

export interface OwedLease {
  leaseId: string;
  propertyId: string;
  amount: number;
}

export function currentMonthOwed(balances: LeaseBalance[]): { owed: number; leases: OwedLease[] } {
  const leases: OwedLease[] = [];
  for (const b of balances) {
    if (b.balance <= 0) continue;
    // A missing figure must not read as nothing owed.
    if (b.balance0To30 === undefined) throw new Error("Buildium did not return the 0-30 day balance.");
    const amount = roundCurrency(Math.min(b.balance0To30, b.balance));
    if (amount > 0) leases.push({ leaseId: b.leaseId, propertyId: b.propertyId, amount });
  }
  return { owed: roundCurrency(leases.reduce((sum, l) => sum + l.amount, 0)), leases };
}

export function delinquencyAverage(months: Array<{ owed: number; rentRoll: number }>): number | null {
  const rates = months.filter((m) => m.rentRoll > 0).map((m) => (m.owed / m.rentRoll) * 100);
  return rates.length === 0 ? null : roundPercent(rates.reduce((a, b) => a + b, 0) / rates.length);
}

// ---------------------------------------------------------------------------
// Days on market: listing date to signed lease.

export interface SavedListing {
  unitId: number;
  listedDate: string;
}

export interface DaysOnMarketRow {
  unitId: number;
  propertyId: number;
  signedDate: string;
  listedDate: string | null;
  days: number | null;
}

const MAX_LISTING_AGE_DAYS = 365;

// One row per lease signed in the period. The listing is the first one saved
// since the unit's previous lease was signed, so a re-listing doesn't restart
// the count. A lease with no listing (a tenant already in place) isn't counted.
export function daysOnMarketRows(
  leases: BuildiumLease[],
  listings: SavedListing[],
  from: string,
  to: string
): DaysOnMarketRow[] {
  const signed = leases
    .filter((l) => l.CreatedDateTime)
    .map((l) => ({ unitId: l.UnitId, propertyId: l.PropertyId, date: nyDateOnly(l.CreatedDateTime!) }));
  return signed
    .filter((s) => s.date >= from && s.date <= to)
    .map((s) => {
      const previous = signed
        .filter((o) => o.unitId === s.unitId && o.date < s.date)
        .reduce((latest, o) => (o.date > latest ? o.date : latest), "");
      const listedDate =
        listings
          .filter(
            (l) =>
              l.unitId === s.unitId &&
              l.listedDate <= s.date &&
              l.listedDate > previous &&
              daysApart(l.listedDate, s.date) <= MAX_LISTING_AGE_DAYS
          )
          .map((l) => l.listedDate)
          .sort()[0] ?? null;
      return {
        unitId: s.unitId,
        propertyId: s.propertyId,
        signedDate: s.date,
        listedDate,
        days: listedDate ? daysApart(listedDate, s.date) : null,
      };
    })
    .sort((a, b) => b.signedDate.localeCompare(a.signedDate));
}

export function averageDays(rows: DaysOnMarketRow[]): number | null {
  const days = rows.flatMap((r) => (r.days === null ? [] : [r.days]));
  return days.length === 0 ? null : Math.ceil(days.reduce((a, b) => a + b, 0) / days.length);
}

// ---------------------------------------------------------------------------
// Owner retention over the trailing 12 months.

export interface RetentionRow {
  owner: string;
  status: "kept" | "lost" | "sold";
  leftDate: string | null;
  propertyIds: number[];
  reason: string;
}

const ownerName = (o: BuildiumOwner) =>
  o.CompanyName?.trim() || `${o.FirstName ?? ""} ${o.LastName ?? ""}`.trim() || `Owner ${o.Id}`;

const normalize = (address: string) => address.toLowerCase().replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();

// Co-owners of a property count as one owner.
function ownerGroups(owners: BuildiumOwner[]): BuildiumOwner[][] {
  const parent = new Map<number, number>(owners.map((o) => [o.Id, o.Id]));
  const find = (id: number): number => {
    while (parent.get(id) !== id) id = parent.get(id)!;
    return id;
  };
  const holder = new Map<number, number>();
  for (const o of owners) {
    for (const propertyId of o.PropertyIds ?? []) {
      const first = holder.get(propertyId);
      if (first === undefined) holder.set(propertyId, o.Id);
      else parent.set(find(o.Id), find(first));
    }
  }
  const groups = new Map<number, BuildiumOwner[]>();
  for (const o of owners) {
    const root = find(o.Id);
    groups.set(root, [...(groups.get(root) ?? []), o]);
  }
  return [...groups.values()];
}

// An owner is lost when none of their properties is still with us. Selling
// doesn't count against retention: it's recorded by moving the property's
// renewal file in LeadSimple to "Owner Selling Property".
export function ownerRetention(
  owners: BuildiumOwner[],
  properties: BuildiumProperty[],
  leases: BuildiumLease[],
  renewals: LeadSimpleProcess[],
  asOf: string,
  today: string
): { rows: RetentionRow[]; kept: number; lost: number; sold: number; ratePercent: number | null } {
  const windowStart = yearBefore(asOf);
  const byId = new Map(properties.map((p) => [p.Id, p]));
  const lossDates = new Map(
    estimatePropertyLossDates(properties.filter((p) => !p.IsActive), leases, owners).map((e) => [
      Number(e.propertyId),
      e.estimatedLossDate,
    ])
  );
  const decisions = [...findTerminatingCandidates(renewals)].map(([address, c]) => ({
    address: normalize(address),
    stage: c.stage,
  }));
  const stageFor = (p: BuildiumProperty) => {
    const street = normalize(p.Address?.AddressLine1 ?? p.Name ?? "");
    if (!street) return null;
    return decisions.find((d) => d.address === street || d.address.startsWith(`${street} `))?.stage ?? null;
  };
  const firstLease = new Map<number, string>();
  for (const l of leases) {
    if (!l.LeaseFromDate) continue;
    const known = firstLease.get(l.PropertyId);
    if (!known || l.LeaseFromDate < known) firstLease.set(l.PropertyId, l.LeaseFromDate);
  }

  const rows: RetentionRow[] = [];
  for (const group of ownerGroups(owners)) {
    const ids = [...new Set(group.flatMap((o) => o.PropertyIds ?? []))].filter((id) => byId.has(id));
    if (ids.length === 0) continue;
    // Owners who arrived during the 12 months aren't part of the comparison.
    // Someone who left and came back counts from the day they came back, not
    // from the leases of their first stay.
    const cameBack = ids.map((id) => OWNER_DATES.get(id)?.returned);
    const starts = (
      cameBack.every(Boolean)
        ? cameBack
        : [...group.map((o) => o.ManagementAgreementStartDate), ...ids.map((id) => firstLease.get(id))]
    ).filter((d): d is string => Boolean(d));
    if (starts.length > 0 && starts.sort()[0].slice(0, 10) > windowStart) continue;

    // An inactive property has left. A leaving date still ahead is only the end
    // of a lease that is running, so it is dated today.
    const leftOn = (id: number) => (lossDates.get(id)! > today ? today : lossDates.get(id)!);
    const gone = ids.filter((id) => !byId.get(id)!.IsActive && lossDates.has(id));
    // Someone who left after the date asked about was still with us on it.
    const stillOurs = ids.filter((id) => byId.get(id)!.IsActive || (gone.includes(id) && leftOn(id) > asOf));
    const departed = gone.filter((id) => leftOn(id) >= windowStart && leftOn(id) <= asOf);
    const owner = group.map(ownerName).join(" & ");
    if (stillOurs.length > 0) {
      rows.push({ owner, status: "kept", leftDate: null, propertyIds: stillOurs, reason: "" });
      continue;
    }
    if (departed.length === 0) continue;
    const stages = departed.map((id) => stageFor(byId.get(id)!));
    const sold = stages.every((s) => s === "Owner Selling Property");
    rows.push({
      owner,
      status: sold ? "sold" : "lost",
      leftDate: departed.map(leftOn).sort().at(-1)!,
      propertyIds: departed,
      reason: sold
        ? "sold"
        : stages.includes("Owner Terminating Management")
          ? "left management"
          : "no reason on the renewal file",
    });
  }

  const count = (status: RetentionRow["status"]) => rows.filter((r) => r.status === status).length;
  const kept = count("kept");
  const lost = count("lost");
  return {
    rows,
    kept,
    lost,
    sold: count("sold"),
    ratePercent: kept + lost === 0 ? null : roundPercent((kept / (kept + lost)) * 100),
  };
}
