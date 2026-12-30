import {
  fetchActiveLeases,
  fetchActiveManagedUnits,
  fetchLeasesByStatus,
  fetchOutstandingBalances,
  fetchOwners,
  fetchProperties,
  fetchRentalListings,
} from "../buildium/client.js";
import { fetchLeaseRenewalProcesses, summarizeLeaseRenewalRate, type LeadSimpleProcess } from "../leadsimple/client.js";
import { isLeadSimpleConnected } from "../config/env.js";
import { nyDateOnly } from "../kpi/businessHours.js";
import { summarizeOccupancy } from "../kpi/occupancy.js";
import { getExcludedPropertyIds } from "../kpi/terminatedProperties.js";
import {
  averageDays,
  currentMonthOwed,
  daysOnMarketRows,
  delinquencyAverage,
  leasesOnUnits,
  monthEndCapture,
  ownerRetention,
  yearBefore,
  type DaysOnMarketRow,
} from "../kpi/portfolioManager.js";
import {
  getDelinquencyMonths,
  getListings,
  saveDelinquencyMonth,
  saveListings,
} from "../db/managerRepository.js";
import { logError } from "../lib/logger.js";

export const MANAGER_ROLE = "portfolio_manager";
export const MANAGER_2027 = "2027-Q1";
const FIRST_DAY = "2027-01-01";

export async function saveCurrentListings(): Promise<void> {
  const listings = await fetchRentalListings();
  await saveListings(
    listings.flatMap((l) => (l.ListingDate ? [{ unitId: l.Unit.Id, listedDate: l.ListingDate.slice(0, 10) }] : []))
  );
}

export async function loadOccupancy() {
  const [allUnits, allLeases, excluded] = await Promise.all([
    fetchActiveManagedUnits(),
    fetchActiveLeases(),
    getExcludedPropertyIds(),
  ]);
  const units = allUnits.filter((u) => !excluded.has(String(u.PropertyId)));
  const activeLeases = leasesOnUnits(allLeases, units);
  return { units, activeLeases, ratePercent: summarizeOccupancy(units.length, activeLeases).occupancyRatePercent };
}

// Null when LeadSimple can't be read: without it a sale looks like a loss.
async function renewalProcesses(): Promise<LeadSimpleProcess[] | null> {
  if (!isLeadSimpleConnected()) return null;
  const result = await fetchLeaseRenewalProcesses();
  return result.connected ? result.data : null;
}

export async function loadRenewals(asOf: string) {
  const processes = await renewalProcesses();
  if (!processes) return null;
  const since = yearBefore(asOf);
  const summary = summarizeLeaseRenewalRate(processes, since, asOf);
  const rows = processes
    .filter((p) => summarizeLeaseRenewalRate([p], since, asOf).decidedCount === 1)
    .map((p) => ({
      address: p.properties[0]?.address ?? p.name,
      createdAt: p.created_at,
      stage: p.stage!.name,
      renewed: summarizeLeaseRenewalRate([p], since, asOf).renewedCount === 1,
    }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { ...summary, rows };
}

export async function loadRetention(asOf: string) {
  const [owners, properties, leases, processes] = await Promise.all([
    fetchOwners(),
    fetchProperties(),
    fetchLeasesByStatus(["Active", "Past", "Future"]),
    renewalProcesses(),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  return processes ? ownerRetention(owners, properties, leases, processes, asOf, today) : null;
}

export async function loadDaysRows(from: string, asOf: string): Promise<DaysOnMarketRow[]> {
  const [leases, listings] = await Promise.all([fetchLeasesByStatus(["Active", "Past", "Future"]), getListings()]);
  return daysOnMarketRows(leases, listings, from, asOf);
}

// Records this month once its measure date arrives. Only a month inside the
// quarter being refreshed, and none before 2027.
async function captureDelinquency(periodStart: string, periodEnd: string): Promise<void> {
  const capture = monthEndCapture(nyDateOnly(new Date().toISOString()));
  if (!capture) return;
  const { monthEnd, replace } = capture;
  if (monthEnd < periodStart || monthEnd > periodEnd || monthEnd < FIRST_DAY) return;
  if (!replace && (await getDelinquencyMonths(monthEnd, monthEnd)).length > 0) return;
  const [balances, activeLeases] = await Promise.all([fetchOutstandingBalances(), fetchActiveLeases()]);
  const rentRoll = activeLeases.reduce((sum, l) => sum + (l.AccountDetails?.Rent ?? 0), 0);
  if (rentRoll <= 0) throw new Error("No rent on the active leases, so there is nothing to compare against.");
  await saveDelinquencyMonth({ monthEnd, rentRoll, ...currentMonthOwed(balances) }, replace);
}

type WriteSnapshot = (
  role: string,
  kpiName: string,
  period: string,
  periodStart: string,
  periodEnd: string,
  hasData: boolean,
  actualValue: number | null,
  targetValue: number,
  higherIsBetter: boolean,
  sourceSystem: string
) => Promise<void>;

export async function syncPortfolioManagerKpis(
  write: WriteSnapshot,
  period: string,
  periodStart: string,
  periodEnd: string,
  asOfDate: string
): Promise<void> {
  // A figure that can't be read leaves the last one standing.
  const save = async (
    kpiName: string, target: number, higherIsBetter: boolean, source: string,
    figure: () => Promise<number | null | undefined>
  ) => {
    try {
      const value = await figure();
      if (value === undefined) return;
      await write(MANAGER_ROLE, kpiName, period, periodStart, periodEnd, value !== null, value, target, higherIsBetter, source);
    } catch (err) {
      logError("Portfolio Manager KPI failed", { kpiName, period, error: err instanceof Error ? err.message : String(err) });
    }
  };

  // Buildium only knows which properties are active today, so a finished
  // quarter keeps the last occupancy and retention figures it had.
  if (asOfDate >= new Date().toISOString().slice(0, 10)) {
    await save("Portfolio Occupancy Rate", 95, true, "buildium", async () => (await loadOccupancy()).ratePercent);
    await save("Owner Retention", 90, true, "buildium", async () => (await loadRetention(asOfDate))?.ratePercent);
  }
  await save("Lease Renewal Rate", 70, true, "lead_simple", async () => (await loadRenewals(asOfDate))?.ratePercent);
  await save("Days on Market", 21, false, "buildium", async () => averageDays(await loadDaysRows(periodStart, asOfDate)));
  await save("Delinquency Rate", 3, false, "buildium", async () => {
    await captureDelinquency(periodStart, periodEnd);
    return delinquencyAverage(await getDelinquencyMonths(periodStart, periodEnd));
  });
}
