import { loadEnv, isRentEngineConnected, isLeadSimpleConnected, isGoogleReviewsConnected } from "../config/env.js";
import {
  fetchLeasesByStatus,
  fetchActiveLeases,
  fetchAllLeases,
  fetchLeaseTransactions,
  fetchLeaseRecurringTransactions,
  fetchActiveManagedUnits,
  fetchOutstandingBalances,
  fetchVendors,
  fetchBankAccounts,
  fetchBankAccountReconciliations,
} from "../buildium/client.js";
import { upsertCachedMetric, recordCacheRefreshFailure } from "../db/metricCache.js";
import { startSyncRun, completeSyncRun, failSyncRun } from "../db/syncLog.js";
import {
  summarizeMonthlyCollectionRates,
  resolveLeaseBalancesPerMonth,
  monthsSinceYearsAgo,
  buildDuePerMonth,
  leaseOverlapsWindow,
  extractSecurityDepositWithheld,
  summarizeSecurityDepositWithheld,
  securityDepositMoveOutWindow,
} from "../kpi/rentCollection.js";
import { securityDepositWithheldRows, renewalRateRows } from "../kpi/leaseRows.js";
import { findExtendedGraceOccurrences } from "../kpi/extendedNoticeTracking.js";
import { syncCallActivityForPeriod } from "../rentengine/callActivitySync.js";
import { resolvePeriod, periodToSnapshotLabel, quartersToRefresh } from "../kpi/period.js";
import { logError, logInfo } from "../lib/logger.js";
import { summarizeOccupancy, summarizeDelinquencyRate, summarizeRenewalRate, mostRecentRentEffectiveDate } from "../kpi/occupancy.js";
import { getOrFetchLeasingPerformanceForAllUnits } from "../rentengine/leasingPerformanceCache.js";
import { summarizeDaysOnMarket, summarizeShowingCompletionRate, fetchUnits } from "../rentengine/client.js";
import {
  summarizeReconciliationAccuracy,
  summarizeRentProcessingAccuracy,
  summarizeVendorCompliance,
  summarize1099Compliance,
  type ReconciliationAccuracyInput,
} from "../kpi/bookkeeperMetrics.js";
import {
  fetchApplicationProcesses,
  summarizeApplicationProcessingTime,
  fetchApplicationsWithTasksForResponseTimeliness,
  summarizeApplicantResponseTimeliness,
  fetchLeaseRenewalProcesses,
  summarizeLeaseRenewalRate,
  fetchMoveInTasks,
  summarizePropertyReadiness,
  fetchResidentResponseTasks,
  summarizeResidentResponseTime,
  fetchLeaseRenewalTasks,
  summarizeRenewalFollowUpTimeliness,
  fetchTaskCompletionTasks,
  summarizeTaskCompletionRate,
  fetchWorkflowComplianceData,
  summarizeWorkflowCompliance,
  fetchLeasingResponseTasks,
  summarizeLeasingResponseTime,
} from "../leadsimple/client.js";
import { getExcludedPropertyIds } from "../kpi/terminatedProperties.js";
import { getKpiDefinitionIdsByName, upsertKpiSnapshot } from "../db/kpiRepository.js";
import { syncBusinessDevelopmentKpis, BDM_ROLE } from "./businessDevelopmentSync.js";
import { syncBookkeepingKpis, BOOKKEEPER_ROLE, BOOKKEEPING_2027 } from "./bookkeepingSync.js";
import { syncPortfolioCoordinatorKpis, COORDINATOR_ROLE, COORDINATOR_2027 } from "./portfolioCoordinatorSync.js";
import { syncPortfolioAssociateKpis, ASSOCIATE_ROLE } from "./portfolioAssociateSync.js";
import { syncPortfolioSupportKpis, SUPPORT_ROLE, SUPPORT_2027 } from "./portfolioSupportSync.js";
import { syncPortfolioManagerKpis, saveCurrentListings, MANAGER_ROLE, MANAGER_2027 } from "./portfolioManagerSync.js";
import { fetchGoogleReviewSummary } from "../google/placesClient.js";
import { upsertTodaySnapshot } from "../db/googleReviewSnapshots.js";

// ============================================================================
// Shared cache-refresh logic — ADDED 2026-07-18, per Jason directly
// (relayed from the LimeHQ project's investigation): most of the
// dashboard's cache-backed tiles ("Not connected"/"Couldn't load") had
// never actually been refreshed even once, because the sync endpoints
// below only ever ran when someone manually clicked something that called
// them — no button, no schedule, for 5 of 8 sync jobs. Each function here
// is the SAME logic the corresponding POST /api/sync/* route in
// syncRoutes.ts already ran, extracted so it has exactly one
// implementation, called from two places: the manual route (still exists,
// still works exactly as before) and the automatic scheduler below (new).
// See src/jobs/scheduler.ts for what actually calls these on a timer.
// ============================================================================

export async function refreshRentCollectionCache(): Promise<void> {
  const syncLogId = await startSyncRun("buildium", "rent_collection_cache_refresh");
  try {
    // CHANGED 2026-07-28, per Jason directly, for the Rent Collection
    // chart's year-over-year rebuild: fetchAllLeases() (Active + Past +
    // Future) instead of fetchActiveLeases() only, so a lease that has
    // SINCE moved out still counts as due for the months it was really
    // active last year — see buildDuePerMonth's own comment in
    // rentCollection.ts for the matching LeaseToDate upper-bound fix this
    // required.
    const allLeases = await fetchAllLeases();
    const monthsInWindow = monthsSinceYearsAgo(new Date(), 2);
    // Trim to leases that can actually appear in the window before the
    // expensive per-lease transaction fetch below — see leaseOverlapsWindow's
    // own comment for why this is a pure performance filter, not a
    // correctness one (buildDuePerMonth would already exclude the same
    // leases from its output, just after paying for their transactions).
    const leases = allLeases.filter((l) => leaseOverlapsWindow(l, monthsInWindow));
    const duePerMonth = buildDuePerMonth(leases, monthsInWindow);

    const balancesByLease: ReturnType<typeof resolveLeaseBalancesPerMonth>[] = [];
    for (const lease of leases) {
      const transactions = await fetchLeaseTransactions(String(lease.Id));
      balancesByLease.push(resolveLeaseBalancesPerMonth(String(lease.Id), transactions));
    }

    const rentCollection = summarizeMonthlyCollectionRates(duePerMonth, balancesByLease.flat());
    await upsertCachedMetric("rent_collection_extended", "portfolio", "buildium", rentCollection);

    await completeSyncRun(syncLogId, leases.length);
    logInfo("Rent collection sync completed", { syncLogId, leaseCount: leases.length, totalLeasesInAccount: allLeases.length });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordCacheRefreshFailure("rent_collection_extended", "portfolio", "buildium", message);
    await failSyncRun(syncLogId, message);
    logError("Rent collection sync failed", { syncLogId, error: message });
    throw err;
  }
}

export async function refreshSecurityDepositWithheldCache(): Promise<void> {
  const syncLogId = await startSyncRun("buildium", "security_deposit_withheld_cache_refresh");
  try {
    const pastLeases = await fetchLeasesByStatus(["Past"]);
    const window = securityDepositMoveOutWindow(new Date());
    const candidateLeases = pastLeases.filter(
      (l) => l.LeaseToDate !== null && l.LeaseToDate >= window.start && l.LeaseToDate <= window.end
    );

    const withheldByLeaseId = new Map<string, ReturnType<typeof extractSecurityDepositWithheld>>();
    for (const lease of candidateLeases) {
      const transactions = await fetchLeaseTransactions(String(lease.Id));
      withheldByLeaseId.set(String(lease.Id), extractSecurityDepositWithheld(String(lease.Id), transactions));
    }

    const rows = securityDepositWithheldRows(candidateLeases, withheldByLeaseId, window);
    const summary = summarizeSecurityDepositWithheld(rows);
    await upsertCachedMetric("security_deposit_withheld", "portfolio", "buildium", { summary, rows });

    await completeSyncRun(syncLogId, candidateLeases.length);
    logInfo("Security deposit withheld sync completed", { syncLogId, ...summary });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordCacheRefreshFailure("security_deposit_withheld", "portfolio", "buildium", message);
    await failSyncRun(syncLogId, message);
    logError("Security deposit withheld sync failed", { syncLogId, error: message });
    throw err;
  }
}

export async function refreshRenewalRateCache(): Promise<void> {
  const syncLogId = await startSyncRun("buildium", "renewal_rate_cache_refresh");
  try {
    const allLeases = await fetchAllLeases();
    const recentCutoff = new Date();
    recentCutoff.setUTCDate(recentCutoff.getUTCDate() - 400);
    const recentCutoffStr = recentCutoff.toISOString().slice(0, 10);
    const leasesToCheck = allLeases.filter(
      (l) => l.LeaseStatus !== "Past" || (l.LeaseToDate !== null && l.LeaseToDate >= recentCutoffStr)
    );

    const rentEffectiveDateByLeaseId = new Map<string, string>();
    for (const lease of leasesToCheck) {
      const recurring = await fetchLeaseRecurringTransactions(String(lease.Id));
      const rentDate = mostRecentRentEffectiveDate(
        recurring.map((r) => ({ firstOccurrenceDate: r.FirstOccurrenceDate, lineGlAccountIds: r.Lines.map((l) => l.GLAccountId) }))
      );
      if (rentDate) rentEffectiveDateByLeaseId.set(String(lease.Id), rentDate);
    }

    const now = new Date();
    const summary = summarizeRenewalRate(allLeases, rentEffectiveDateByLeaseId, now);
    const rows = renewalRateRows(allLeases, rentEffectiveDateByLeaseId, now);

    await upsertCachedMetric("renewal_rate", "portfolio", "buildium", { summary, rows });

    await completeSyncRun(syncLogId, leasesToCheck.length);
    logInfo("Renewal rate sync completed", { syncLogId, ...summary });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordCacheRefreshFailure("renewal_rate", "portfolio", "buildium", message);
    await failSyncRun(syncLogId, message);
    logError("Renewal rate sync failed", { syncLogId, error: message });
    throw err;
  }
}

// Google Reviews (Top of Mind) — ADDED 2026-07-30, per Jason directly. One
// call to Google's Places API gets the current rating + review count; those
// two numbers get cached (for the tile's "live" headline, same 10-min TTL
// pattern as every other cached metric here) AND recorded as today's row in
// dashboard_google_review_snapshots, which is what lets "new reviews this
// period" be computed later by diffing against an earlier day's row. Skips
// silently (not an error) when the Google key/place ID aren't configured —
// same "optional integration" pattern as RentEngine/LeadSimple.
export async function refreshGoogleReviewsCache(): Promise<void> {
  if (!isGoogleReviewsConnected()) return;

  const syncLogId = await startSyncRun("google", "google_reviews_cache_refresh");
  try {
    const summary = await fetchGoogleReviewSummary();
    await upsertCachedMetric("google_reviews_current", "portfolio", "google", summary);
    await upsertTodaySnapshot(summary.rating, summary.reviewCount);
    await completeSyncRun(syncLogId, 1);
    logInfo("Google Reviews sync completed", { syncLogId, ...summary });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordCacheRefreshFailure("google_reviews_current", "portfolio", "google", message);
    await failSyncRun(syncLogId, message);
    logError("Google Reviews sync failed", { syncLogId, error: message });
    throw err;
  }
}

// Extended Grace (Financials section) — ADDED 2026-07-29, per Jason
// directly. Needs each active lease's FULL transaction history to find
// every month since the notice-law change where rent landed inside the
// "extra grace" gap — same one-fetchLeaseTransactions-call-per-lease cost
// as Rent Collection above, so this cannot run live on page load either.
// See src/kpi/extendedNoticeTracking.ts for the actual day-math and NSF
// exclusion. Scoped to currently-active leases only, same accepted
// limitation Rent Collection's own comment documents — a lease that has
// since moved out drops out of this tracker too, not retroactively kept.
export async function refreshExtendedGraceCache(): Promise<void> {
  const syncLogId = await startSyncRun("buildium", "extended_grace_cache_refresh");
  try {
    const activeLeases = await fetchActiveLeases();
    const groups: { leaseId: string; occurrences: ReturnType<typeof findExtendedGraceOccurrences> }[] = [];

    const asOfDate = new Date();
    for (const lease of activeLeases) {
      const transactions = await fetchLeaseTransactions(String(lease.Id));
      const occurrences = findExtendedGraceOccurrences(transactions, lease.LeaseFromDate, asOfDate);
      if (occurrences.length > 0) {
        groups.push({ leaseId: String(lease.Id), occurrences });
      }
    }

    await upsertCachedMetric("extended_grace_late_payers", "portfolio", "buildium", { groups });

    await completeSyncRun(syncLogId, activeLeases.length);
    logInfo("Extended grace sync completed", { syncLogId, leaseCount: activeLeases.length, flaggedLeaseCount: groups.length });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordCacheRefreshFailure("extended_grace_late_payers", "portfolio", "buildium", message);
    await failSyncRun(syncLogId, message);
    logError("Extended grace sync failed", { syncLogId, error: message });
    throw err;
  }
}

export async function refreshCallActivityCache(): Promise<void> {
  if (!isRentEngineConnected()) return;
  const env = loadEnv();
  if (!env.RENTENGINE_ACCOUNT_ID) return;

  const syncLogId = await startSyncRun("rent_engine", "call_activity_sync");
  try {
    const range = resolvePeriod("this_month");
    const result = await syncCallActivityForPeriod(
      `${range.from}T00:00:00Z`,
      `${range.to}T23:59:59Z`,
      env.RENTENGINE_ACCOUNT_ID
    );

    await upsertCachedMetric("call_activity_this_month", "portfolio", "rent_engine", result);
    await completeSyncRun(syncLogId, result.prospectsScanned);
    logInfo("RentEngine call activity sync completed", { syncLogId, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordCacheRefreshFailure("call_activity_this_month", "portfolio", "rent_engine", message);
    await failSyncRun(syncLogId, message);
    logError("RentEngine call activity sync failed", { syncLogId, error: message });
    throw err;
  }
}

// RentEngine per-unit leasing-performance data (feeds Property Health, Days
// on Market, Completion Rate, New Prospects, Showings Completed) — this one
// has no dedicated /api/sync/* route today; getOrFetchLeasingPerformanceForAllUnits
// (src/rentengine/leasingPerformanceCache.ts) already has its own 10-minute
// freshness check and in-flight-request dedupe, so calling it here on a
// schedule is enough to keep it warm — it no-ops if already fresh. Scoped
// to "this month," the same default range the dashboard's tiles request
// when no period is selected.
//
// FIXED 2026-07-30, per Judge's code-quality review: this used to be the
// only refresh function in this file that didn't follow the rest of the
// file's startSyncRun/completeSyncRun/failSyncRun + recordCacheRefreshFailure
// pattern — a failure here was invisible everywhere except a generic log
// line (never written to dashboard_sync_log, so /api/sync/status can't
// reflect it; never set last_error on the cache row, so the frontend's
// stale/error indicators for this data wouldn't show anything wrong even
// after hours of silent failures). Brought in line with every other
// function in this file. recordCacheRefreshFailure uses the SAME cache
// key getOrFetchLeasingPerformanceForAllUnits itself writes to, so a
// failure here correctly shows up against the real cached row a tile
// would actually read.
export async function refreshRentEngineLeasingPerformanceCache(): Promise<void> {
  if (!isRentEngineConnected()) return;
  const range = resolvePeriod("this_month");
  const fromDate = `${range.from}T00:00:00Z`;
  const toDate = `${range.to}T23:59:59Z`;
  const cacheKey = `leasing_performance_all_units_${fromDate}_${toDate}`;
  const syncLogId = await startSyncRun("rent_engine", "rentengine_leasing_performance_cache_refresh");
  try {
    const result = await getOrFetchLeasingPerformanceForAllUnits(fromDate, toDate);
    if (result.error) {
      await recordCacheRefreshFailure(cacheKey, "portfolio", "rent_engine", result.error);
      await failSyncRun(syncLogId, result.error);
      logError("Scheduled RentEngine leasing-performance refresh failed", { syncLogId, error: result.error });
      return;
    }
    await completeSyncRun(syncLogId, result.rows?.length ?? 0);
    if (!result.cached) {
      logInfo("Scheduled RentEngine leasing-performance refresh completed", { syncLogId, unitCount: result.rows?.length ?? 0 });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordCacheRefreshFailure(cacheKey, "portfolio", "rent_engine", message);
    await failSyncRun(syncLogId, message);
    logError("Scheduled RentEngine leasing-performance refresh failed", { syncLogId, error: message });
    throw err;
  }
}

// ADDED 2026-07-19, per Jason directly: this used to be manual-only (see
// the POST /api/sync/team-performance-kpis route this was extracted from,
// same pattern as every other job above) — meaning dashboard_kpi_snapshots
// only ever got a row for whatever quarter someone happened to click "sync"
// during. Scheduling it means the Quarterly Trend chart on the Team
// Performance tab actually accumulates real history going forward, instead
// of staying permanently empty. Writes into dashboard_kpi_snapshots for
// the CURRENT quarter — Neo's schema is designed to hold one row per
// (kpi_definition, quarter), so re-running this mid-quarter just updates
// that same quarter's row (upsertKpiSnapshot's ON CONFLICT), it never
// creates duplicates or corrupts a past quarter.
async function writeSnapshotForEveryDisplayGroup(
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
): Promise<void> {
  const definitionIds = await getKpiDefinitionIdsByName(role, kpiName, period);
  for (const kpiDefinitionId of definitionIds) {
    await upsertKpiSnapshot({
      kpiDefinitionId,
      period,
      periodStart,
      periodEnd,
      hasData,
      actualValue,
      targetValue,
      higherIsBetter,
      sourceSystem,
    });
  }
}

export async function runTeamPerformanceKpisSync(): Promise<Record<string, unknown>> {
  const syncLogId = await startSyncRun("buildium", "team_performance_kpis_sync");
  try {
    const now = new Date();
    const period = periodToSnapshotLabel("this_quarter", now);
    const quarterStartMonth = Math.floor(now.getUTCMonth() / 3) * 3;
    const periodStart = new Date(Date.UTC(now.getUTCFullYear(), quarterStartMonth, 1)).toISOString().slice(0, 10);
    // Stored on the snapshot row as the quarter's real calendar end — but
    // NEVER passed as the "to" bound into a KPI calculation itself (same
    // future-dates issue already fixed elsewhere: This Month/Quarter/Year
    // reaching past today). asOfDate clamps every KPI calculation's "to"
    // bound to today; periodEnd is kept separately, for storage only.
    const periodEnd = new Date(Date.UTC(now.getUTCFullYear(), quarterStartMonth + 3, 0)).toISOString().slice(0, 10);
    const asOfDate = now.toISOString().slice(0, 10);
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
    const monthEnd = now.toISOString().slice(0, 10);

    // Business Development Manager, from 2027-Q1. First, with its own try, so
    // another role's failed pull can't stop it, nor it theirs.
    if (isLeadSimpleConnected()) {
      for (const quarter of quartersToRefresh(now)) {
        try {
          if ((await getKpiDefinitionIdsByName(BDM_ROLE, "New Doors Signed", quarter.period)).length > 0) {
            await syncBusinessDevelopmentKpis(writeSnapshotForEveryDisplayGroup, quarter.period, quarter.from, quarter.to, quarter.asOf);
          }
        } catch (err) {
          logError("Business Development KPI sync failed", {
            period: quarter.period,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    // Bookkeeping Coordinator, from 2027-Q1 (the daily reconciliation record is
    // its own hourly job). The first quarter listed is the current one.
    for (const [index, quarter] of quartersToRefresh(now).entries()) {
      try {
        if ((await getKpiDefinitionIdsByName(BOOKKEEPER_ROLE, "Invoice Processing Time", quarter.period)).length > 0) {
          await syncBookkeepingKpis(writeSnapshotForEveryDisplayGroup, quarter.period, quarter.from, quarter.to, quarter.asOf, index === 0);
        }
      } catch (err) {
        logError("Bookkeeping KPI sync failed", { period: quarter.period, error: err instanceof Error ? err.message : String(err) });
      }
    }

    // Portfolio Coordinator, from 2027-Q1.
    if (isLeadSimpleConnected()) {
      for (const quarter of quartersToRefresh(now)) {
        try {
          if ((await getKpiDefinitionIdsByName(COORDINATOR_ROLE, "Renewal Offer Timeliness", quarter.period)).length > 0) {
            await syncPortfolioCoordinatorKpis(writeSnapshotForEveryDisplayGroup, quarter.period, quarter.from, quarter.to, quarter.asOf);
          }
        } catch (err) {
          logError("Portfolio Coordinator KPI sync failed", { period: quarter.period, error: err instanceof Error ? err.message : String(err) });
        }
      }
    }

    // Portfolio Associate, from 2027-Q1.
    if (isLeadSimpleConnected() && isRentEngineConnected()) {
      for (const quarter of quartersToRefresh(now)) {
        try {
          if ((await getKpiDefinitionIdsByName(ASSOCIATE_ROLE, "Inquiry Response", quarter.period)).length > 0) {
            await syncPortfolioAssociateKpis(writeSnapshotForEveryDisplayGroup, quarter.period, quarter.from, quarter.to, quarter.asOf);
          }
        } catch (err) {
          logError("Portfolio Associate KPI sync failed", { period: quarter.period, error: err instanceof Error ? err.message : String(err) });
        }
      }
    }

    // Portfolio Support Specialist, from 2027-Q1.
    if (isLeadSimpleConnected()) {
      for (const quarter of quartersToRefresh(now)) {
        try {
          if ((await getKpiDefinitionIdsByName(SUPPORT_ROLE, "Overdue Tasks at Month-End", quarter.period)).length > 0) {
            await syncPortfolioSupportKpis(writeSnapshotForEveryDisplayGroup, quarter.period, quarter.from, quarter.to, quarter.asOf);
          }
        } catch (err) {
          logError("Portfolio Support Specialist KPI sync failed", { period: quarter.period, error: err instanceof Error ? err.message : String(err) });
        }
      }
    }

    // Listing dates, for Days on Market. Saved all the time, since a home
    // leased in 2027 may have been listed well before.
    try {
      await saveCurrentListings();
    } catch (err) {
      logError("Could not save listing dates", { error: err instanceof Error ? err.message : String(err) });
    }

    // Portfolio Manager, from 2027-Q1.
    for (const quarter of quartersToRefresh(now)) {
      try {
        if ((await getKpiDefinitionIdsByName(MANAGER_ROLE, "Owner Retention", quarter.period)).length > 0) {
          await syncPortfolioManagerKpis(writeSnapshotForEveryDisplayGroup, quarter.period, quarter.from, quarter.to, quarter.asOf);
        }
      } catch (err) {
        logError("Portfolio Manager KPI sync failed", { period: quarter.period, error: err instanceof Error ? err.message : String(err) });
      }
    }

    // Portfolio Manager, before 2027.
    const olderManager = period < MANAGER_2027;
    const [allUnits, activeLeases, excludedPropertyIds] = await Promise.all([
      fetchActiveManagedUnits(),
      fetchActiveLeases(),
      getExcludedPropertyIds(),
    ]);
    const units = allUnits.filter((u) => !excludedPropertyIds.has(String(u.PropertyId)));
    const occupancy = summarizeOccupancy(units.length, activeLeases);
    if (olderManager) {
      await writeSnapshotForEveryDisplayGroup(
        "portfolio_manager", "Portfolio Occupancy Rate", period, periodStart, periodEnd,
        true, occupancy.occupancyRatePercent, 95, true, "buildium"
      );
    }

    const balances = await fetchOutstandingBalances();
    const delinquencyRate = summarizeDelinquencyRate(balances, activeLeases);
    if (olderManager) {
      await writeSnapshotForEveryDisplayGroup(
        "portfolio_manager", "Delinquency Rate", period, periodStart, periodEnd,
        delinquencyRate.ratePercent !== null, delinquencyRate.ratePercent, 3, false, "buildium"
      );
    }

    // Lease Renewal Rate is a fixed trailing-12-month window (the vendor's
    // own label reads "(12 mo)"), scoped by each process's created_at.
    if (olderManager && isLeadSimpleConnected()) {
      const renewalWindowStart = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const renewalProcesses = await fetchLeaseRenewalProcesses();
      if (renewalProcesses.connected && renewalProcesses.data) {
        const renewalRate = summarizeLeaseRenewalRate(renewalProcesses.data, renewalWindowStart, asOfDate);
        await writeSnapshotForEveryDisplayGroup(
          "portfolio_manager", "Lease Renewal Rate", period, periodStart, periodEnd,
          renewalRate.ratePercent !== null, renewalRate.ratePercent, 70, true, "lead_simple"
        );
      }
    }

    if (isRentEngineConnected()) {
      const leasingPerf = await getOrFetchLeasingPerformanceForAllUnits(monthStart, monthEnd);
      if (leasingPerf.connected && leasingPerf.rows) {
        const dom = summarizeDaysOnMarket(leasingPerf.rows);
        if (olderManager) {
          await writeSnapshotForEveryDisplayGroup(
            "portfolio_manager", "Days on Market", period, periodStart, periodEnd,
            dom.avgDaysOnMarket !== null, dom.avgDaysOnMarket, 21, false, "rent_engine"
          );
        }

        // Portfolio Assistant — no-ops until a matching KPI definition
        // exists (getKpiDefinitionIdsByName finds none), starts writing
        // real snapshots the moment that migration lands, no code change
        // needed then.
        const reUnits = await fetchUnits();
        if (reUnits.connected && reUnits.data) {
          const showingCompletion = summarizeShowingCompletionRate(leasingPerf.rows, reUnits.data);
          await writeSnapshotForEveryDisplayGroup(
            "portfolio_assistant", "Showing Completion Rate", period, periodStart, periodEnd,
            showingCompletion.ratePercent !== null, showingCompletion.ratePercent, 95, true, "rent_engine"
          );
        }
      }
    }

    // Property Readiness / Resident Response Time — ADDED 2026-07-20, per
    // Jason directly, against real vendor screenshots. Both are scored
    // cumulatively over the whole quarter so far (periodStart to
    // asOfDate), same window shape as Lease Renewal Rate above, not the
    // "current month only" window Days on Market/Showing Completion Rate
    // use.
    if (isLeadSimpleConnected() && period < COORDINATOR_2027) {
      const moveInTasks = await fetchMoveInTasks(periodStart);
      if (moveInTasks.connected && moveInTasks.data) {
        const propertyReadiness = summarizePropertyReadiness(moveInTasks.data, periodStart, asOfDate);
        await writeSnapshotForEveryDisplayGroup(
          "portfolio_assistant", "Property Readiness", period, periodStart, periodEnd,
          propertyReadiness.ratePercent !== null, propertyReadiness.ratePercent, 100, true, "lead_simple"
        );
      }

      const residentTasks = await fetchResidentResponseTasks(periodStart);
      if (residentTasks.connected && residentTasks.data) {
        const residentResponse = summarizeResidentResponseTime(residentTasks.data, periodStart, asOfDate);
        await writeSnapshotForEveryDisplayGroup(
          "portfolio_assistant", "Resident Response Time", period, periodStart, periodEnd,
          residentResponse.averageHours !== null, residentResponse.averageHours, 24, false, "lead_simple"
        );
      }
    }

    // Bookkeeper
    const vendors = await fetchVendors();
    const vendorCompliance = summarizeVendorCompliance(vendors);
    // From 2027 every bookkeeping figure is computed above, on its own.
    const olderBookkeeping = period < BOOKKEEPING_2027;
    if (olderBookkeeping) {
      await writeSnapshotForEveryDisplayGroup(
        "bookkeeper", "Vendor Compliance", period, periodStart, periodEnd,
        vendorCompliance.compliancePercent !== null, vendorCompliance.compliancePercent, 100, true, "buildium"
      );
    }
    const nineNine = summarize1099Compliance(vendors);
    if (olderBookkeeping) {
      await writeSnapshotForEveryDisplayGroup(
        "bookkeeper", "1099 Compliance", period, periodStart, periodEnd,
        nineNine.compliancePercent !== null, nineNine.compliancePercent, 100, true, "buildium"
      );
    }

    const bankAccounts = await fetchBankAccounts();
    const reconInputs: ReconciliationAccuracyInput[] = [];
    for (const account of bankAccounts) {
      const { reconcilable, reconciliations } = await fetchBankAccountReconciliations(account.Id);
      reconInputs.push({ account, reconcilable, reconciliations });
    }
    const reconciliationAccuracy = summarizeReconciliationAccuracy(reconInputs, periodStart, asOfDate);
    if (olderBookkeeping) {
      await writeSnapshotForEveryDisplayGroup(
        "bookkeeper", "Reconciliation Accuracy", period, periodStart, periodEnd,
        reconciliationAccuracy.accuracyPercent !== null, reconciliationAccuracy.accuracyPercent, 100, true, "buildium"
      );
    }

    const transactionsByLease: Awaited<ReturnType<typeof fetchLeaseTransactions>>[] = [];
    for (const lease of activeLeases) {
      transactionsByLease.push(await fetchLeaseTransactions(String(lease.Id)));
    }
    const rentProcessingAccuracy = summarizeRentProcessingAccuracy(transactionsByLease, periodStart, asOfDate);
    if (olderBookkeeping) {
      await writeSnapshotForEveryDisplayGroup(
        "bookkeeper", "Rent Processing Accuracy", period, periodStart, periodEnd,
        rentProcessingAccuracy.accuracyPercent !== null, rentProcessingAccuracy.accuracyPercent, 100, true, "buildium"
      );
    }

    // Leasing Specialist
    let applicantResponseTimelinessPercent: number | null = null;
    let applicationProcessingTimeHours: number | null = null;
    let renewalFollowUpTimelinessPercent: number | null = null;
    let taskCompletionRatePercent: number | null = null;
    let workflowCompliancePercent: number | null = null;
    let leasingResponseTimeHours: number | null = null;
    if (isLeadSimpleConnected()) {
      const applicationsResult = await fetchApplicationProcesses();
      if (applicationsResult.connected && applicationsResult.data) {
        const processingTime = summarizeApplicationProcessingTime(applicationsResult.data, periodStart, asOfDate);
        applicationProcessingTimeHours = processingTime.averageHours;
        await writeSnapshotForEveryDisplayGroup(
          "leasing_specialist", "Application Processing Time", period, periodStart, periodEnd,
          processingTime.averageHours !== null, processingTime.averageHours, 48, false, "lead_simple"
        );
      }

      // CHANGED 2026-07-26, per Jason directly: the "(90d)" trailing window
      // this used to assume was stale vendor wording — a real screenshot
      // showed an explicit quarter-to-date range instead, so this now uses
      // the same periodStart/asOfDate window as the KPIs above.
      const responseData = await fetchApplicationsWithTasksForResponseTimeliness(periodStart);
      if (responseData.connected && responseData.data) {
        const responseTimeliness = summarizeApplicantResponseTimeliness(
          responseData.data.processes,
          responseData.data.tasksByProcessId,
          periodStart,
          asOfDate
        );
        applicantResponseTimelinessPercent = responseTimeliness.ratePercent;
        await writeSnapshotForEveryDisplayGroup(
          "leasing_specialist", "Applicant Response Timeliness", period, periodStart, periodEnd,
          responseTimeliness.ratePercent !== null, responseTimeliness.ratePercent, 95, true, "lead_simple"
        );
      }

      // ADDED 2026-07-27, per Jason directly. On-time rule is a disclosed
      // approximation -- see summarizeRenewalFollowUpTimeliness's own
      // comment in src/leadsimple/client.ts for the full story.
      const renewalTasksResult = await fetchLeaseRenewalTasks(periodStart);
      if (renewalTasksResult.connected && renewalTasksResult.data) {
        const renewalFollowUp = summarizeRenewalFollowUpTimeliness(renewalTasksResult.data, periodStart, asOfDate);
        renewalFollowUpTimelinessPercent = renewalFollowUp.ratePercent;
        await writeSnapshotForEveryDisplayGroup(
          "leasing_specialist", "Renewal Follow-Up Timeliness", period, periodStart, periodEnd,
          renewalFollowUp.ratePercent !== null, renewalFollowUp.ratePercent, 95, true, "lead_simple"
        );
      }

      // The Administrative Assistant ends with 2026. The role that replaced it
      // has a "Task Completion Rate" of its own, which these must not overwrite.
      if (period < SUPPORT_2027) {
        // Administrative Assistant — ADDED 2026-07-27, per Jason directly.
        // On-time rule is vendor-confirmed exactly; population is a
        // disclosed approximation -- see summarizeTaskCompletionRate's own
        // comment in src/leadsimple/client.ts for the full story.
        const taskCompletionResult = await fetchTaskCompletionTasks(periodStart);
        if (taskCompletionResult.connected && taskCompletionResult.data) {
          const taskCompletion = summarizeTaskCompletionRate(taskCompletionResult.data, periodStart, asOfDate);
          taskCompletionRatePercent = taskCompletion.ratePercent;
          await writeSnapshotForEveryDisplayGroup(
            "administrative_assistant", "Task Completion Rate", period, periodStart, periodEnd,
            taskCompletion.ratePercent !== null, taskCompletion.ratePercent, 95, true, "lead_simple"
          );
        }

        // Administrative Assistant — ADDED 2026-07-27, per Jason directly.
        // Compliance rule is vendor-confirmed exactly; process-type scope is
        // a disclosed approximation -- see summarizeWorkflowCompliance's own
        // comment in src/leadsimple/client.ts for the full story.
        const workflowDataResult = await fetchWorkflowComplianceData(periodStart);
        if (workflowDataResult.connected && workflowDataResult.data) {
          const workflowCompliance = summarizeWorkflowCompliance(workflowDataResult.data, periodStart, asOfDate);
          workflowCompliancePercent = workflowCompliance.ratePercent;
          await writeSnapshotForEveryDisplayGroup(
            "administrative_assistant", "Workflow Compliance", period, periodStart, periodEnd,
            workflowCompliance.ratePercent !== null, workflowCompliance.ratePercent, 100, true, "lead_simple"
          );
        }

        // Administrative Assistant — ADDED 2026-07-27, per Jason directly.
        // Formula is vendor-confirmed exactly (due_at to completed_at,
        // business hours) -- see summarizeLeasingResponseTime's own comment
        // in src/leadsimple/client.ts for the full story, including why the
        // snapshot's own sourceSystem stays "lead_simple" even though the
        // KPI DEFINITION carries both an RE and LS badge.
        const leasingResponseResult = await fetchLeasingResponseTasks(periodStart);
        if (leasingResponseResult.connected && leasingResponseResult.data) {
          const leasingResponseTime = summarizeLeasingResponseTime(leasingResponseResult.data, periodStart, asOfDate);
          leasingResponseTimeHours = leasingResponseTime.averageHours;
          await writeSnapshotForEveryDisplayGroup(
            "administrative_assistant", "Leasing Response Time", period, periodStart, periodEnd,
            leasingResponseTime.averageHours !== null, leasingResponseTime.averageHours, 24, false, "lead_simple"
          );
        }
      }
    }

    const summary = {
      period,
      occupancyRatePercent: occupancy.occupancyRatePercent,
      delinquencyRatePercent: delinquencyRate.ratePercent,
      vendorCompliancePercent: vendorCompliance.compliancePercent,
      nineNineCompliancePercent: nineNine.compliancePercent,
      reconciliationAccuracyPercent: reconciliationAccuracy.accuracyPercent,
      rentProcessingAccuracyPercent: rentProcessingAccuracy.accuracyPercent,
      applicantResponseTimelinessPercent,
      applicationProcessingTimeHours,
      renewalFollowUpTimelinessPercent,
      taskCompletionRatePercent,
      workflowCompliancePercent,
      leasingResponseTimeHours,
    };
    await completeSyncRun(syncLogId, bankAccounts.length + vendors.length + activeLeases.length);
    logInfo("Team Performance KPIs sync completed", { syncLogId, ...summary });
    return summary;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await failSyncRun(syncLogId, message);
    logError("Team Performance KPIs sync failed", { syncLogId, error: message });
    throw err;
  }
}
