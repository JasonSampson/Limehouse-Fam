import {
  fetchBankAccounts,
  fetchBankAccountReconciliations,
  hasBankActivity,
  fetchBillTimings,
  fetchOwnerPayouts,
  fetchActiveLeases,
  fetchLeaseTransactions,
  fetchVendors,
} from "../buildium/client.js";
import { isBusinessDay, previousBusinessDay, nyDateOnly } from "../kpi/businessHours.js";
import { invoiceRows, invoicePercent, payoutRows, payoutPercent, reconciliationShare, type InvoiceRow, type PayoutRow } from "../kpi/bookkeeping.js";
import { getChecks, recordChecks } from "../db/reconciliationChecks.js";
import { getPayoutExcuses } from "../db/payoutExcuses.js";
import { getKpiDefinitionIdsByName, upsertKpiSnapshot } from "../db/kpiRepository.js";
import { quarterLabelToDateRange } from "../kpi/period.js";
import { summarizeRentProcessingAccuracy, summarizeVendorCompliance } from "../kpi/bookkeeperMetrics.js";
import { mapWithConcurrency } from "../lib/concurrency.js";
import { logError } from "../lib/logger.js";

export const BOOKKEEPER_ROLE = "bookkeeper";
export const BOOKKEEPING_2027 = "2027-Q1";

const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

// Notes, for today, whether each account is reconciled through the previous
// business day. Accounts Buildium can't report on (externally linked cards)
// are left out. An account with nothing new since its last reconciliation has
// nothing to reconcile, so it counts as current.
export async function recordReconciliationCheck(now: Date = new Date()): Promise<void> {
  const today = nyDateOnly(now.toISOString());
  if (!isBusinessDay(today)) return;
  const required = previousBusinessDay(today);

  const checks: Array<Parameters<typeof recordChecks>[0][number]> = [];
  for (const account of await fetchBankAccounts()) {
    if (!account.IsActive) continue;
    const { reconcilable, reconciliations } = await fetchBankAccountReconciliations(account.Id);
    if (!reconcilable) continue;
    const through = reconciliations.map((r) => r.StatementEndingDate.slice(0, 10)).sort().pop() ?? null;
    const isCurrent =
      through !== null && (through >= required || !(await hasBankActivity(account.Id, nextDay(through), required)));
    checks.push({
      date: today,
      bankAccountId: account.Id,
      accountName: account.Name ?? `Account ${account.Id}`,
      reconciledThrough: through,
      isCurrent,
    });
  }
  await recordChecks(checks);
}

export async function loadInvoiceRows(from: string, to: string): Promise<InvoiceRow[]> {
  const today = nyDateOnly(new Date().toISOString());
  return invoiceRows(await fetchBillTimings(from, to), from, to, today);
}

export async function loadPayoutRows(from: string, to: string): Promise<PayoutRow[]> {
  const [payouts, excuses] = await Promise.all([fetchOwnerPayouts(from, to), getPayoutExcuses(from, to)]);
  return payoutRows(payouts, from, to, excuses);
}

// Rewrites one quarter's payout figure straight after an excuse is added or
// removed, including a quarter the scheduled recount no longer visits.
export async function refreshPayoutKpi(period: string): Promise<void> {
  const { from, to } = quarterLabelToDateRange(period);
  const today = nyDateOnly(new Date().toISOString());
  const value = payoutPercent(await loadPayoutRows(from, to < today ? to : today));
  for (const kpiDefinitionId of await getKpiDefinitionIdsByName(BOOKKEEPER_ROLE, "Owner Disbursement Timeliness", period)) {
    await upsertKpiSnapshot({
      kpiDefinitionId,
      period,
      periodStart: from,
      periodEnd: to,
      hasData: value !== null,
      actualValue: value,
      targetValue: 100,
      higherIsBetter: true,
      sourceSystem: "buildium",
    });
  }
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

// Each figure stands alone, so one failed pull can't hold back the others.
// isCurrentQuarter: vendor files only show how they stand now, so a finished
// quarter keeps the last figure taken while it was running.
export async function syncBookkeepingKpis(
  write: WriteSnapshot,
  period: string,
  periodStart: string,
  periodEnd: string,
  asOfDate: string,
  isCurrentQuarter: boolean
): Promise<void> {
  const save = async (kpiName: string, compute: () => Promise<number | null>) => {
    try {
      const value = await compute();
      await write(BOOKKEEPER_ROLE, kpiName, period, periodStart, periodEnd, value !== null, value, 100, true, "buildium");
    } catch (err) {
      logError("Bookkeeping KPI failed", { kpiName, period, error: err instanceof Error ? err.message : String(err) });
    }
  };
  const today = nyDateOnly(new Date().toISOString());

  await save("Reconciliation Accuracy", async () =>
    reconciliationShare(await getChecks(periodStart, asOfDate), periodStart, asOfDate, today)
  );
  await save("Invoice Processing Time", async () => invoicePercent(await loadInvoiceRows(periodStart, asOfDate)));
  await save("Owner Disbursement Timeliness", async () => payoutPercent(await loadPayoutRows(periodStart, asOfDate)));
  await save("Rent Processing Accuracy", async () => {
    const leases = await fetchActiveLeases();
    const transactions = await mapWithConcurrency(leases, 10, (lease) => fetchLeaseTransactions(String(lease.Id)));
    return summarizeRentProcessingAccuracy(transactions, periodStart, asOfDate).accuracyPercent;
  });
  if (isCurrentQuarter) {
    await save("Vendor Compliance", async () => summarizeVendorCompliance(await fetchVendors()).compliancePercent);
  }
}
