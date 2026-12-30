import express, { Router } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireLogin, requirePermission, type AuthedRequest } from "../auth/session.js";
import { z } from "zod";
import { getScoredRoles, getKpiDefinitions } from "../db/kpiRepository.js";
import { getLiveEntry, removeEntry, saveEntry } from "../db/kpiEntries.js";
import {
  canViewRole,
  canViewPeriod,
  visiblePeriod,
  FIRST_STAFF_DATE,
  OVERRIDE_PERMISSION,
  ALL_ROLES_PERMISSION,
} from "../auth/teamPerformanceAccess.js";
import { readWorkbook } from "../lib/xlsxRead.js";
import { parseTracker, trackerQuarter } from "../kpi/tracker.js";
import { getLatestTrackerUpload, saveTrackerUpload } from "../db/trackerUploads.js";
import { loadOwnerLeads, loadPlanConversions, BDM_ROLE } from "../jobs/businessDevelopmentSync.js";
import { loadInvoiceRows, loadPayoutRows, refreshPayoutKpi, BOOKKEEPER_ROLE, BOOKKEEPING_2027 } from "../jobs/bookkeepingSync.js";
import {
  loadShowingRows,
  loadInquiryRows,
  loadInspectionRows,
  loadResidentOrderRows,
  loadAssociateTaskRows,
  tasksReadAt,
  ASSOCIATE_ROLE,
  ASSOCIATE_2027,
} from "../jobs/portfolioAssociateSync.js";
import { loadSupportTaskRows, loadOverdueRows, SUPPORT_ROLE, SUPPORT_2027 } from "../jobs/portfolioSupportSync.js";
import {
  loadDaysRows,
  loadOccupancy,
  loadRenewals,
  loadRetention,
  MANAGER_ROLE,
  MANAGER_2027,
} from "../jobs/portfolioManagerSync.js";
import { getDelinquencyMonths } from "../db/managerRepository.js";
import { missedMonths } from "../kpi/portfolioManager.js";
import { nyDateOnly } from "../kpi/businessHours.js";
import { getPayoutExcuses, savePayoutExcuse, removePayoutExcuse } from "../db/payoutExcuses.js";
import { getChecks } from "../db/reconciliationChecks.js";
import {
  loadResponseRows,
  loadProcessingRows,
  loadRenewalRows,
  loadTaskRows,
  StillLoadingError,
  recordsTakenAt,
  COORDINATOR_ROLE,
  COORDINATOR_2027,
} from "../jobs/portfolioCoordinatorSync.js";
import { newDoorRows } from "../kpi/businessDevelopment.js";
import { periodToSnapshotLabel, resolvePeriod, quarterLabelToDateRange, periodEnumSchema, type PeriodKey } from "../kpi/period.js";
import { logError } from "../lib/logger.js";
import { mapWithConcurrency } from "../lib/concurrency.js";
import {
  fetchActiveManagedUnits,
  fetchActiveLeases,
  fetchOutstandingBalances,
  fetchVendors,
  fetchBankAccounts,
  fetchBankAccountReconciliations,
  fetchLeaseTransactions,
  fetchProperties,
} from "../buildium/client.js";
import { unitStatusRows } from "../kpi/leaseRows.js";
import { propertyAddressById, withPropertyAddress, unitNumberByLeaseId, withUnitNumber } from "../kpi/propertyLookup.js";
import { delinquentLeaseRows } from "../buildium/delinquency.js";
import { getExcludedPropertyIds } from "../kpi/terminatedProperties.js";
import {
  vendorComplianceExplainRows,
  nineNineComplianceExplainRows,
  reconciliationAccuracyExplainRows,
  rentProcessingAccuracyExplainRows,
  summarizeRentProcessingAccuracy,
  type ReconciliationAccuracyInput,
} from "../kpi/bookkeeperMetrics.js";
import { getOrFetchLeasingPerformanceForAllUnits } from "../rentengine/leasingPerformanceCache.js";
import {
  daysOnMarketExplainRows,
  showingCompletionRateExplainRows,
  fetchUnits,
  summarizeDaysOnMarket,
} from "../rentengine/client.js";
import {
  fetchApplicationProcesses,
  applicationProcessingTimeExplainRows,
  fetchApplicationsWithTasksForResponseTimeliness,
  applicantResponseTimelinessExplainRows,
  fetchLeaseRenewalProcesses,
  leaseRenewalRateExplainRows,
  fetchMoveInTasks,
  propertyReadinessExplainRows,
  fetchResidentResponseTasks,
  residentResponseTimeExplainRows,
  fetchLeaseRenewalTasks,
  renewalFollowUpTimelinessExplainRows,
  fetchTaskCompletionTasks,
  taskCompletionRateExplainRows,
  fetchWorkflowComplianceData,
  workflowComplianceExplainRows,
  fetchLeasingResponseTasks,
  leasingResponseTimeExplainRows,
} from "../leadsimple/client.js";

export const teamPerformanceRoutes = Router();

// The shared-password check-password/status routes that used to live here
// are gone — real per-person Microsoft sign-in replaced the shared password
// entirely (see migrations/0007_drop_team_performance_password.ts).
// /roles is now gated the same way CEO View is: signed in AND Admin.

// CONSOLIDATED 2026-07-30, per Judge's code-quality review — see
// periodEnumSchema's own comment in src/kpi/period.ts.
const periodQuerySchema = periodEnumSchema.default("this_quarter");

const QUARTER_LABEL_PATTERN = /^\d{4}-Q[1-4]$/;

// ADDED 2026-07-19, per Jason directly, against a real vendor screenshot:
// the vendor's Team Performance tab has its OWN dedicated Q1-Q4 quarter
// tabs, independent of the shared this_month/this_quarter/etc. dropdown
// used everywhere else on the dashboard — a `quarter` param (e.g.
// "2026-Q3") lets the frontend jump straight to any quarter of the current
// year. Falls back to the existing `period`-based resolution (which
// correctly lands on the REAL current quarter via periodToSnapshotLabel)
// when no explicit quarter is given, so the page still defaults sensibly
// on first load.
teamPerformanceRoutes.get("/api/team-performance/roles", requireLogin, requirePermission("dashboard.team_performance.view"), asyncHandler(async (req: AuthedRequest, res) => {
  try {
    const quarterParam = req.query.quarter;
    let snapshotLabel: string;
    if (typeof quarterParam === "string" && QUARTER_LABEL_PATTERN.test(quarterParam)) {
      snapshotLabel = quarterParam;
    } else {
      const parsed = periodQuerySchema.safeParse(req.query.period);
      const period: PeriodKey = parsed.success ? parsed.data : "this_quarter";
      snapshotLabel = periodToSnapshotLabel(period);
    }
    snapshotLabel = visiblePeriod(req.user!.permissions, snapshotLabel);

    const { from, to } = quarterLabelToDateRange(snapshotLabel);

    // Quarterly Trend — real history across every quarter of the currently
    // viewed year (matches the Q1-Q4 tab set), per role. Only actually
    // populates once the (separately scheduled) KPI snapshot sync has run
    // for a given quarter — a quarter with no snapshot data at all for a
    // role just carries hasData:false so the frontend can honestly skip it
    // rather than drawing a fake empty bar.
    const year = Number(snapshotLabel.slice(0, 4));
    const quarterLabelsThisYear = [1, 2, 3, 4].map((q) => `${year}-Q${q}`);
    const otherQuarters = quarterLabelsThisYear.filter((label) => label !== snapshotLabel);

    const [roles, ...otherResults] = await Promise.all([
      getScoredRoles(snapshotLabel, "team_performance"),
      ...otherQuarters.map((label) => getScoredRoles(label, "team_performance")),
    ]);

    const resultsByQuarter = new Map(otherQuarters.map((label, i) => [label, otherResults[i]]));
    resultsByQuarter.set(snapshotLabel, roles);

    // Filtered here, not in the page, so nobody receives a role they may not see.
    const permissions = req.user!.permissions;
    const visibleRoles = roles.filter((role) => canViewRole(permissions, role.role));

    const rolesWithTrend = visibleRoles.map((role) => ({
      ...role,
      trend: quarterLabelsThisYear.map((label) => {
        const match = resultsByQuarter.get(label)!.find((r) => r.role === role.role);
        return {
          period: label,
          hasData: (match?.scoredKpiCount ?? 0) > 0,
          percentOfMax: match?.percentOfMax ?? 0,
          totalPayoutUsd: match?.totalPayoutUsd ?? 0,
        };
      }),
    }));

    res.json({
      period: snapshotLabel,
      periodStart: from,
      periodEnd: to,
      roles: rolesWithTrend,
      seesHistory: permissions.includes(ALL_ROLES_PERMISSION),
      canOverride: permissions.includes(OVERRIDE_PERMISSION),
      // The tracker speaks for several roles, so uploading needs both.
      canUpload: permissions.includes(OVERRIDE_PERMISSION) && permissions.includes(ALL_ROLES_PERMISSION),
    });
  } catch (err) {
    logError("GET /api/team-performance/roles failed", { error: String(err) });
    res.status(500).json({ error: "Failed to load Team Performance data." });
  }
}));

// KPI "explain" drill-down — click a KPI, see the plain-English formula
// plus the real records behind the number, matching the vendor site's own
// "tap any KPI to see the data behind it" pattern. Only the KPIs with a
// real, live-verified formula (2026-07-05) are wired here — anything else
// 404s with a clear message rather than fabricating an explanation.
function periodForExplain(quarterParam: unknown): string {
  return typeof quarterParam === "string" && QUARTER_LABEL_PATTERN.test(quarterParam)
    ? quarterParam
    : periodToSnapshotLabel("this_quarter");
}

const KPI_EXPLAIN_FORMULAS: Record<string, string> = {
  "Showings Completed as Scheduled": "Accompanied showings scheduled this quarter under the associate's name. Completed ones against ones they cancelled.",
  "Inquiry Response": "Inquiries that arrived this quarter from someone who wrote or called.",
  "New-Management & Move-In Inspections": "Move-in and property onboarding inspection tasks due this quarter.",
  "Resident Inspect Orders": "Resident Inspect tasks due this quarter.",
  "Overdue Tasks at Month-End": "Tasks still open and overdue at the end of each month's last business day.",
  "Owner Retention": "Owners still with Limehouse, out of those from 12 months ago.",
  "Renewal Offer Timeliness": "Share of renewal offers sent at least 90 days before the lease ends.",
  "Invoice Processing Time": "Bills whose deadline (due date plus 7 days) fell in this quarter. Late ones are listed first; a bill still unpaid counts as late.",
  "Owner Disbursement Timeliness": "Owner Draw payouts, one per property. First round by the 12th (later if needed to allow 5 business days after the 5th), second by the 20th, never due on a weekend or holiday. Excused payouts are left out of the figure.",
  "Comebacks": "New owners who cancel, back out or are released within 60 days of signing, from the new business tracker.",
  "New Doors Signed": "Leads marked Won/Agreement Signed in LeadSimple's Prospective Owners pipeline, by signing date. Multi-family credit: 2-4 units = 2 doors, 5-9 = 4, 10+ = 6.",
  "Plan-to-Plus Conversions": "Owners whose first Limehouse Plus management fee posted this quarter and who had been paying the Plan fee for more than 45 days before it. A new client who switches within 45 days is not a conversion. Counted once per owner.",
  "Portfolio Occupancy Rate": "Occupied units ÷ total managed units, including the 1 commercial property, excluding properties Jason's team has terminated management on but Buildium hasn't closed out yet. A unit counts as occupied only if it has a real Active lease with a current tenant on file.",
  "Delinquency Rate": "Sum of TotalBalance across active leases with a positive balance ÷ sum of monthly rent across all active leases. Source: Buildium /leases/outstandingbalances and the rent field on active leases.",
  "Reconciliation Accuracy": "Across active bank accounts, how many fully-completed months in this period have a finished bank reconciliation (statement ending date in that month, marked finished). A partial current month never counts. Accounts with $0 balance and no reconciliations are excluded (nothing to reconcile).",
  "Rent Processing Accuracy": "1 − (operational payment reversals ÷ total payments), across every active lease this period. NSF/bounced/chargeback reversals are tenant-caused, not a processing error, so they're excluded from the percentage (but listed below for reference).",
  "Vendor Compliance": "Of your active maintenance/trade vendors (Contractors category), the share with both a tax ID on file and current (non-expired) liability insurance.",
  "1099 Compliance": "Of your active maintenance/trade vendors flagged for 1099 reporting, the share that have a tax ID on file.",
  "Days on Market": "True days_on_market from RentEngine's per-unit leasing-performance report (resets when a unit is re-listed).",
  "Application Processing Time": "Average hours from when an application came in to when it closed out, across every Applications Process both created AND closed this period.",
  "Applicant Response Timeliness": "Of every Application that came in over the trailing 90 days, the share where the first task on it got completed within 24 hours. Applications with no completed task yet count against the rate. Note: this counts only applications that arrived in the last 90 days — it deliberately excludes old, already-closed applications whose only recent activity is an unrelated administrative task (e.g. a bookkeeping fee charge), which would otherwise skew the score with stale backlog noise.",
  "Showing Completion Rate": "Showings completed ÷ showings scheduled, across AVAILABLE listings only (RentEngine's own unit status isn't \"Leased\") for the selected period. RentEngine doesn't break showings into accompanied vs. self-guided, so self-showings can't be excluded from either side.",
  "Property Readiness": "Of the tasks in LeadSimple's Move In Process due this period, the share completed by their due date. A task not yet completed counts against the rate. Source: LeadSimple tasks on the 06 Move In Process workflow.",
  "Resident Response Time": "Average business hours (Mon-Fri, 9am-5pm Eastern, excluding US federal holidays) for Addison to complete her own email/todo/meet tasks in LeadSimple, from task creation to completion.",
  // ADDED 2026-07-27, per Jason directly. On-time rule is a disclosed
  // approximation, not vendor-confirmed exactly -- see the note builder in
  // team-performance.js and the comment above summarizeRenewalFollowUpTimeliness
  // in src/leadsimple/client.ts for the full story.
  "Renewal Follow-Up Timeliness": "Of the real todo tasks on the 07 Lease Renewal Process completed this period, the share completed by (or before) their due date's calendar day. Source: LeadSimple tasks, kind = todo.",
  // ADDED 2026-07-27, per Jason directly. On-time rule is vendor-confirmed
  // exactly (their own note text); population is a disclosed
  // approximation -- see the note builder in team-performance.js and the
  // comment above summarizeTaskCompletionRate in src/leadsimple/client.ts.
  "Task Completion Rate": "Of the real todo and process-kind tasks assigned to Belinda, completed this period, the share completed on or before the due date's calendar day (Eastern Time). Source: LeadSimple tasks, kind = todo or process.",
  // ADDED 2026-07-27, per Jason directly, against a real vendor drilldown
  // screenshot. Compliance rule (skipped=0 and late=0) is confirmed exact
  // against all 9 visible rows; process-type scope (Applications/Move
  // In/Marketing only) is a disclosed approximation -- see the note
  // builder in team-performance.js and the comment above
  // summarizeWorkflowCompliance in src/leadsimple/client.ts.
  "Workflow Compliance": "Of the 05 Applications/06 Move In/04 Marketing Processes created this period with at least one task assigned to Belinda, the share where none of her tasks were skipped and none were completed late (an incomplete task doesn't count against her on its own). Source: LeadSimple processes and tasks, assignee.email = assistant@limehousepm.com.",
  // ADDED 2026-07-27, per Jason directly, against a real vendor drilldown
  // screenshot (the vendor's own modal is titled "Resident Response Time
  // -- Admin Assistant", reusing that name/style from the unrelated
  // Portfolio Assistant KPI -- matched in the frontend title override, not
  // here). Formula confirmed exact from the screenshot's own note text.
  "Leasing Response Time": "Average business hours (Mon-Fri, 9am-5pm Eastern, excluding US federal holidays) for Belinda to complete her own email/todo/meet tasks in LeadSimple, measured from each task's due date to its completion (not from when it was assigned). A task finished before its own due date scores 0 hours.",
  // CORRECTED 2026-07-19, per Jason directly, against a real vendor
  // screenshot: enumerates the same 4 non-renewal outcomes the vendor's
  // own note text lists by name — the underlying scoring logic already
  // handled all 4 correctly (anything outside Upcoming/Send Lease counts
  // as decided), this only makes the wording as explicit as the vendor's.
  "Lease Renewal Rate": "Lease Renewal Processes in trailing 12 months. Rate = renewed ÷ decided, where \"decided\" excludes still-in-progress processes (e.g. Send Lease, Upcoming). \"Renewed\" = a completed Lease Renewed outcome; non-renewal outcomes (owner/tenant non-renewal, owner terminating management, owner relisting, owner selling) count as not renewed.",
};

// ADDED 2026-07-19, per Jason directly: this used to only accept the
// shared this_month/this_quarter/etc. period, so a KPI clicked while
// viewing a past quarter's Q1-Q4 tab (added above) still explained
// whatever the UNRELATED shared header dropdown happened to be set to,
// not the quarter actually on screen — a real drill-down/tile mismatch,
// exactly what Jason asked this deep-dive to catch. Accepts an explicit
// `quarter` param now, same as /roles above, taking precedence over
// `period`. Note this still can't show TRUE historical records for a
// quarter that's fully in the past — every explain-rows function below
// queries Buildium/RentEngine/LeadSimple live, as of right now, there's
// no stored historical record set to read instead — but the date WINDOW
// passed into each calculation is now at least the real quarter's bounds
// instead of an unrelated one.
teamPerformanceRoutes.get("/api/team-performance/kpi-explain/:kpiName", requireLogin, requirePermission("dashboard.team_performance.view"), asyncHandler(async (req, res) => {
  const kpiName = req.params.kpiName;
  // The records behind a number are as private as the number itself.
  const role = typeof req.query.role === "string" ? req.query.role : "";
  if (!canViewRole((req as AuthedRequest).user!.permissions, role)) {
    res.status(403).json({ error: "You don't have permission to view this." });
    return;
  }
  const formula = KPI_EXPLAIN_FORMULAS[kpiName];
  if (!formula) {
    res.status(404).json({ error: `No live formula/drill-down wired up yet for "${kpiName}".` });
    return;
  }
  const quarterParam = req.query.quarter;
  let from: string;
  let to: string;
  if (typeof quarterParam === "string" && QUARTER_LABEL_PATTERN.test(quarterParam)) {
    const fullQuarter = quarterLabelToDateRange(quarterParam);
    const today = new Date().toISOString().slice(0, 10);
    from = fullQuarter.from;
    to = fullQuarter.to > today ? today : fullQuarter.to;
  } else {
    const parsed = periodQuerySchema.safeParse(req.query.period);
    const period: PeriodKey = parsed.success ? parsed.data : "this_quarter";
    ({ from, to } = resolvePeriod(period));
  }
  // Both the quarter asked about and the dates it resolves to.
  const { permissions } = (req as AuthedRequest).user!;
  if (!canViewPeriod(permissions, periodForExplain(quarterParam)) || (from < FIRST_STAFF_DATE && !permissions.includes(ALL_ROLES_PERMISSION))) {
    res.status(403).json({ error: "You don't have permission to view this." });
    return;
  }

  try {
    const definitions = await getKpiDefinitions("team_performance", periodForExplain(quarterParam));
    if (!definitions.some((d) => d.role === role && d.kpiName === kpiName)) {
      res.status(404).json({ error: `"${kpiName}" is not one of this role's KPIs for that quarter.` });
      return;
    }
    // Show the spreadsheet's own rows when the number came from it.
    const upload = role === BDM_ROLE ? await getLatestTrackerUpload() : null;
    const fullQuarter = quarterLabelToDateRange(periodForExplain(quarterParam));
    const sheet = upload ? trackerQuarter(upload.data, fullQuarter.from, fullQuarter.to) : null;
    const sheetRows = sheet
      ? kpiName === "New Doors Signed"
        ? sheet.doorRows
        : kpiName === "Comebacks"
          ? sheet.comebackRows
          : kpiName === "Plan-to-Plus Conversions"
            ? sheet.conversionRows
            : null
      : null;
    if (sheetRows) {
      res.json({ kpiName, formula: "From your uploaded new business tracker spreadsheet.", rows: sheetRows, source: "spreadsheet" });
      return;
    }
    if (role === BOOKKEEPER_ROLE && periodForExplain(quarterParam) >= BOOKKEEPING_2027) {
      if (kpiName === "Reconciliation Accuracy") {
        res.json({
          kpiName,
          formula:
            "Each business day, whether every account was reconciled through the previous business day. A day counts only if all of them were.",
          columns: "reconciliationDays",
          rows: await getChecks(from, to),
        });
        return;
      }
      if (kpiName === "Invoice Processing Time") {
        const [rows, vendors] = await Promise.all([loadInvoiceRows(from, to), fetchVendors()]);
        const names = new Map(
          vendors.map((v) => [v.Id, v.CompanyName || `${v.FirstName ?? ""} ${v.LastName ?? ""}`.trim()])
        );
        res.json({ kpiName, formula, rows: rows.map((r) => ({ ...r, vendor: names.get(r.vendorId ?? -1) ?? "—" })) });
        return;
      }
      if (kpiName === "Owner Disbursement Timeliness") {
        const [rows, properties] = await Promise.all([loadPayoutRows(from, to), fetchProperties()]);
        const addresses = propertyAddressById(properties);
        res.json({
          kpiName,
          formula,
          rows: rows.map((r) => ({ ...r, address: addresses.get(String(r.propertyId)) ?? String(r.propertyId) })),
          excuses: await getPayoutExcuses(from, to),
          canExcuse: (req as AuthedRequest).user!.permissions.includes(OVERRIDE_PERMISSION),
        });
        return;
      }
    }
    if (role === COORDINATOR_ROLE && periodForExplain(quarterParam) >= COORDINATOR_2027) {
      const loaders = {
        "Applicant Response Timeliness": {
          columns: "coordinatorResponse",
          load: loadResponseRows,
          formula: "Applications received this quarter. Time to the first email, not counting weekends and holidays. Late ones are listed first.",
        },
        "Application Processing Time": {
          columns: "coordinatorProcessing",
          load: loadProcessingRows,
          formula: "Average hours, for applications received this quarter, until the Approved or Denied task opened for the Portfolio Manager. Weekends and holidays don't count. One still waiting past 48 hours counts its hours so far. Applicant Unresponsive files are listed last and not counted.",
        },
        "Renewal Offer Timeliness": {
          columns: "coordinatorRenewals",
          load: loadRenewalRows,
          formula: "Renewals whose offer was due this quarter (lease end less 90 days). Left out: ones closed as not renewing before the offer was due, and Owner/Tenant Non-Renewals, which carry no date.",
        },
        "Task Completion Rate": {
          columns: "coordinatorTasks",
          load: loadTaskRows,
          formula: "LeadSimple tasks due this quarter. On time means completed on or before the due date; an overdue open task counts as late.",
        },
      } as const;
      const found = loaders[kpiName as keyof typeof loaders];
      if (found) {
        const through = kpiName === "Renewal Offer Timeliness" ? fullQuarter.to : to;
        try {
          const rows = found.load(from, through);
          const asOf = new Date(recordsTakenAt()!).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" });
          res.json({ kpiName, formula: `${found.formula} Records as of ${asOf} Eastern.`, columns: found.columns, rows });
        } catch (err) {
          if (!(err instanceof StillLoadingError)) throw err;
          res.status(503).json({ error: err.message });
        }
        return;
      }
    }
    if (role === ASSOCIATE_ROLE && periodForExplain(quarterParam) >= ASSOCIATE_2027) {
      try {
        if (kpiName === "Showings Completed as Scheduled") {
          res.json({
            kpiName,
            formula: "Accompanied showings scheduled this quarter under the associate's name; one property at one time is one showing. The figure is completed ÷ (completed + cancelled by the associate). The rest are listed last and not counted.",
            columns: "associateShowings",
            rows: await loadShowingRows(from, to),
          });
          return;
        }
        if (kpiName === "Inquiry Response") {
          const { rows, notRead } = await loadInquiryRows(from, to);
          res.json({
            kpiName,
            formula: "Inquiries that arrived this quarter from someone who wrote or called. On time means a person replied by the end of the next business day. Late ones are listed first." +
              (notRead > 0 ? ` ${notRead} inquiries haven't been read from RentEngine yet.` : ""),
            columns: "associateInquiries",
            rows,
          });
          return;
        }
        const loaders = {
          "New-Management & Move-In Inspections": {
            load: loadInspectionRows,
            formula: "Inspection tasks in the Move In Process and Property Onboarding due this quarter. On time means ticked on or before the due date.",
          },
          "Resident Inspect Orders": {
            load: loadResidentOrderRows,
            formula: "Tasks naming Resident Inspect due this quarter. On time means ticked on or before the due date.",
          },
          "Task Completion Rate": {
            load: loadAssociateTaskRows,
            formula: "The associate's LeadSimple tasks due this quarter. On time means completed on or before the due date; an overdue open task counts as late.",
          },
        } as const;
        const found = loaders[kpiName as keyof typeof loaders];
        if (found) {
          const rows = found.load(from, to);
          const asOf = new Date(tasksReadAt()!).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" });
          res.json({ kpiName, formula: `${found.formula} Records as of ${asOf} Eastern.`, columns: "coordinatorTasks", rows });
          return;
        }
      } catch (err) {
        if (!(err instanceof StillLoadingError)) throw err;
        res.status(503).json({ error: err.message });
        return;
      }
    }
    if (role === SUPPORT_ROLE && periodForExplain(quarterParam) >= SUPPORT_2027) {
      if (kpiName === "Task Completion Rate" || kpiName === "Overdue Tasks at Month-End") {
        try {
          let found: { formula: string; columns: string; rows: unknown[] };
          if (kpiName === "Task Completion Rate") {
            found = {
              formula: "The specialist's LeadSimple tasks due this quarter. On time means completed on or before the due date; an overdue open task counts as late.",
              columns: "coordinatorTasks",
              rows: loadSupportTaskRows(from, to),
            };
          } else {
            const { monthEnds, rows } = await loadOverdueRows(from, to);
            const checked = monthEnds.map((d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" }));
            found = {
              formula: monthEnds.length === 0
                ? "No month in this quarter has closed and been saved yet."
                : `Tasks due from January 1, 2027 and before the month's last business day, not done by the end of it. Month-ends counted: ${checked.join(", ")}.`,
              columns: "supportOverdue",
              rows,
            };
          }
          const asOf = new Date(tasksReadAt()!).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" });
          res.json({ kpiName, ...found, formula: `${found.formula} Records as of ${asOf} Eastern.` });
        } catch (err) {
          if (!(err instanceof StillLoadingError)) throw err;
          res.status(503).json({ error: err.message });
        }
        return;
      }
    }
    if (role === MANAGER_ROLE && periodForExplain(quarterParam) >= MANAGER_2027) {
      const fullQuarter = quarterLabelToDateRange(periodForExplain(quarterParam));
      const usDate = (d: string) =>
        new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
      const unread = "LeadSimple couldn't be read, so there is nothing to show right now.";
      if (kpiName === "Portfolio Occupancy Rate") {
        const [{ units, activeLeases }, properties] = await Promise.all([loadOccupancy(), fetchProperties()]);
        res.json({
          kpiName,
          formula: "Occupied units out of all managed units, as they stand today. A unit is occupied when it has an active lease with a tenant on it.",
          columns: "managerOccupancy",
          rows: withPropertyAddress(unitStatusRows(units, activeLeases), propertyAddressById(properties)),
        });
        return;
      }
      if (kpiName === "Lease Renewal Rate") {
        const renewals = await loadRenewals(to);
        res.json({
          kpiName,
          formula: renewals
            ? `Renewal files opened in the 12 months to ${usDate(to)} that have been decided: ${renewals.renewedCount} of ${renewals.decidedCount} renewed. Files still in progress aren't counted.`
            : unread,
          columns: "managerRenewals",
          rows: renewals?.rows ?? [],
        });
        return;
      }
      if (kpiName === "Owner Retention") {
        const [retention, properties] = await Promise.all([loadRetention(to), fetchProperties()]);
        const addresses = propertyAddressById(properties);
        res.json({
          kpiName,
          formula: retention
            ? `${retention.kept} of ${retention.kept + retention.lost} owners from 12 months before ${usDate(to)} are still with Limehouse. ${retention.sold} who sold are not counted. Listed below: owners who left or sold.${to < new Date().toISOString().slice(0, 10) ? " This quarter is over and the list is worked out from today's records, so it can differ from the saved figure." : ""}`
            : unread,
          columns: "managerRetention",
          rows: (retention?.rows ?? [])
            .filter((r) => r.status !== "kept")
            .sort((a, b) => (b.leftDate ?? "").localeCompare(a.leftDate ?? ""))
            .map((r) => ({ ...r, properties: r.propertyIds.map((id) => addresses.get(String(id)) ?? String(id)).join(", ") })),
        });
        return;
      }
      if (kpiName === "Days on Market") {
        const [rows, properties] = await Promise.all([loadDaysRows(from, to), fetchProperties()]);
        const addresses = propertyAddressById(properties);
        res.json({
          kpiName,
          formula: "Leases signed this quarter, counted from the day the home was listed. A lease with no saved listing, such as a tenant already in place, isn't counted.",
          columns: "managerDays",
          rows: rows.map((r) => ({ ...r, address: addresses.get(String(r.propertyId)) ?? String(r.propertyId) })),
        });
        return;
      }
      if (kpiName === "Delinquency Rate") {
        const [months, properties] = await Promise.all([
          getDelinquencyMonths(fullQuarter.from, fullQuarter.to),
          fetchProperties(),
        ]);
        const addresses = propertyAddressById(properties);
        const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
        const totals = months.map(
          (m) => `${usDate(m.monthEnd)}: ${money(m.owed)} of ${money(m.rentRoll)} = ${((m.owed / m.rentRoll) * 100).toFixed(1)}%`
        );
        res.json({
          kpiName,
          formula: [
            months.length === 0
              ? "Nothing recorded yet. Each month is recorded on the 30th (the last day of February)."
              : `Rent and charges from the last 30 days still unpaid. ${totals.join("; ")}.`,
            ...missedMonths(fullQuarter.from, fullQuarter.to, nyDateOnly(new Date().toISOString()), months.map((m) => m.monthEnd))
              .map((d) => `${usDate(d)} was not recorded and is left out of the average.`),
          ].join(" "),
          columns: "managerDelinquency",
          rows: months.flatMap((m) =>
            m.leases.map((l) => ({ monthEnd: m.monthEnd, address: addresses.get(l.propertyId) ?? l.propertyId, amount: l.amount }))
          ),
        });
        return;
      }
    }
    switch (kpiName) {
      case "Comebacks": {
        res.json({ kpiName, formula, rows: [] });
        return;
      }
      case "New Doors Signed": {
        res.json({ kpiName, formula, rows: newDoorRows(await loadOwnerLeads(), from, to), from, to });
        return;
      }
      case "Plan-to-Plus Conversions": {
        const [conversions, properties] = await Promise.all([loadPlanConversions(from, to), fetchProperties()]);
        const addresses = propertyAddressById(properties);
        const rows = conversions.map((c) => ({
          owner: c.owner,
          properties: c.propertyIds.map((id) => addresses.get(id) ?? id).join(", "),
          firstPlusDate: c.firstPlusDate,
        }));
        res.json({ kpiName, formula, rows, from, to });
        return;
      }
      // CORRECTED 2026-07-19, per Jason directly, against a real vendor
      // screenshot: this used to return a bare unitId with no property
      // address or unit number at all (occupancyExplainRows) — the vendor's
      // real drill-down shows PROPERTY/UNIT/OCCUPIED columns. Switched to
      // unitStatusRows + withPropertyAddress, the SAME real-address join
      // already used for every other Dashboard drill-down (dashboardRoutes.ts),
      // just never wired up here when this KPI explain route was first built.
      case "Portfolio Occupancy Rate": {
        const [allUnits, activeLeases, excludedPropertyIds, properties] = await Promise.all([
          fetchActiveManagedUnits(),
          fetchActiveLeases(),
          getExcludedPropertyIds(),
          fetchProperties(),
        ]);
        const units = allUnits.filter((u) => !excludedPropertyIds.has(String(u.PropertyId)));
        const rows = withPropertyAddress(unitStatusRows(units, activeLeases), propertyAddressById(properties));
        res.json({ kpiName, formula, rows });
        return;
      }
      case "Delinquency Rate": {
        const [balances, properties, activeLeases] = await Promise.all([
          fetchOutstandingBalances(),
          fetchProperties(),
          fetchActiveLeases(),
        ]);
        const rows = withUnitNumber(
          withPropertyAddress(delinquentLeaseRows(balances), propertyAddressById(properties)),
          unitNumberByLeaseId(activeLeases)
        );
        res.json({ kpiName, formula, rows });
        return;
      }
      case "Vendor Compliance": {
        const vendors = await fetchVendors();
        const rows = vendorComplianceExplainRows(vendors);
        res.json({ kpiName, formula, rows });
        return;
      }
      case "1099 Compliance": {
        const vendors = await fetchVendors();
        const rows = nineNineComplianceExplainRows(vendors);
        res.json({ kpiName, formula, rows });
        return;
      }
      case "Reconciliation Accuracy": {
        const bankAccounts = await fetchBankAccounts();
        const reconInputs: ReconciliationAccuracyInput[] = [];
        for (const account of bankAccounts) {
          const { reconcilable, reconciliations } = await fetchBankAccountReconciliations(account.Id);
          reconInputs.push({ account, reconcilable, reconciliations });
        }
        const rows = reconciliationAccuracyExplainRows(reconInputs, from, to);
        res.json({ kpiName, formula, rows, from, to });
        return;
      }
      case "Rent Processing Accuracy": {
        const [activeLeases, properties] = await Promise.all([fetchActiveLeases(), fetchProperties()]);
        // Concurrency-limited, not fully sequential or fully parallel —
        // fixed 2026-07-26, per Jason directly ("sure does take a long
        // time to load"). Awaiting leases one at a time (~215 leases) was
        // slow; firing all of them at once instead got Buildium to
        // rate-limit us hard enough that even its own retry-with-backoff
        // couldn't recover (CONFIRMED LIVE). A fixed cap of 10 in flight
        // gets most of the speedup without tripping the limit.
        const transactionsByLease = await mapWithConcurrency(activeLeases, 10, (lease) =>
          fetchLeaseTransactions(String(lease.Id))
        );
        const summary = summarizeRentProcessingAccuracy(transactionsByLease, from, to);
        const propertyIdByLeaseId = new Map(activeLeases.map((l) => [String(l.Id), String(l.PropertyId)]));
        const rawRows = rentProcessingAccuracyExplainRows(transactionsByLease, from, to).map((r) => ({
          ...r,
          propertyId: propertyIdByLeaseId.get(r.leaseId) ?? "",
        }));
        const rows = withUnitNumber(
          withPropertyAddress(rawRows, propertyAddressById(properties)),
          unitNumberByLeaseId(activeLeases)
        );
        res.json({
          kpiName,
          formula,
          rows,
          from,
          to,
          paymentCount: summary.paymentCount,
          operationalReversalCount: summary.operationalReversalCount,
          nsfReversalCount: summary.nsfReversalCount,
          activeLeaseCount: activeLeases.length,
        });
        return;
      }
      case "Days on Market": {
        const [leasingPerf, units] = await Promise.all([
          getOrFetchLeasingPerformanceForAllUnits(from, to),
          fetchUnits(),
        ]);
        if (!leasingPerf.connected || !leasingPerf.rows) {
          res.status(502).json({ error: "RentEngine isn't connected — can't load the data behind Days on Market." });
          return;
        }
        const rows = daysOnMarketExplainRows(leasingPerf.rows, units.connected && units.data ? units.data : []);
        const summary = summarizeDaysOnMarket(leasingPerf.rows);
        res.json({
          kpiName,
          formula,
          rows,
          avgDaysOnMarket: summary.avgDaysOnMarket,
          medianDaysOnMarket: summary.medianDaysOnMarket,
        });
        return;
      }
      case "Application Processing Time": {
        const applications = await fetchApplicationProcesses();
        if (!applications.connected || !applications.data) {
          res.status(502).json({ error: "LeadSimple isn't connected — can't load the data behind Application Processing Time." });
          return;
        }
        const rows = applicationProcessingTimeExplainRows(applications.data, from, to);
        res.json({ kpiName, formula, rows, from, to });
        return;
      }
      case "Applicant Response Timeliness": {
        // CHANGED 2026-07-26, per Jason directly: the "(90d)" trailing
        // window this used to assume was based on stale vendor wording — a
        // real screenshot showed an explicit "(2026-07-01 – 2026-07-26)"
        // range instead, matching this route's own quarter-to-date `from`/
        // `to` (already resolved above), not a fixed 90-day lookback.
        const responseData = await fetchApplicationsWithTasksForResponseTimeliness(from);
        if (!responseData.connected || !responseData.data) {
          res.status(502).json({ error: "LeadSimple isn't connected — can't load the data behind Applicant Response Timeliness." });
          return;
        }
        const rows = applicantResponseTimelinessExplainRows(
          responseData.data.processes,
          responseData.data.tasksByProcessId,
          from,
          to
        );
        res.json({ kpiName, formula, rows, from, to });
        return;
      }
      case "Showing Completion Rate": {
        const leasingPerf = await getOrFetchLeasingPerformanceForAllUnits(from, to);
        if (!leasingPerf.connected || !leasingPerf.rows) {
          res.status(502).json({ error: "RentEngine isn't connected — can't load the data behind Showing Completion Rate." });
          return;
        }
        const units = await fetchUnits();
        if (!units.connected || !units.data) {
          res.status(502).json({ error: "RentEngine isn't connected — can't load the data behind Showing Completion Rate." });
          return;
        }
        const rows = showingCompletionRateExplainRows(leasingPerf.rows, units.data);
        res.json({ kpiName, formula, rows });
        return;
      }
      case "Property Readiness": {
        const moveInTasks = await fetchMoveInTasks(from);
        if (!moveInTasks.connected || !moveInTasks.data) {
          res.status(502).json({ error: "LeadSimple isn't connected — can't load the data behind Property Readiness." });
          return;
        }
        const rows = propertyReadinessExplainRows(moveInTasks.data, from, to);
        res.json({ kpiName, formula, rows, from, to });
        return;
      }
      case "Resident Response Time": {
        const residentTasks = await fetchResidentResponseTasks(from);
        if (!residentTasks.connected || !residentTasks.data) {
          res.status(502).json({ error: "LeadSimple isn't connected — can't load the data behind Resident Response Time." });
          return;
        }
        const rows = residentResponseTimeExplainRows(residentTasks.data, from, to);
        res.json({ kpiName, formula, rows, from, to });
        return;
      }
      case "Renewal Follow-Up Timeliness": {
        const renewalTasks = await fetchLeaseRenewalTasks(from);
        if (!renewalTasks.connected || !renewalTasks.data) {
          res.status(502).json({ error: "LeadSimple isn't connected — can't load the data behind Renewal Follow-Up Timeliness." });
          return;
        }
        const rows = renewalFollowUpTimelinessExplainRows(renewalTasks.data, from, to);
        res.json({ kpiName, formula, rows, from, to });
        return;
      }
      case "Task Completion Rate": {
        const belindaTasks = await fetchTaskCompletionTasks(from);
        if (!belindaTasks.connected || !belindaTasks.data) {
          res.status(502).json({ error: "LeadSimple isn't connected — can't load the data behind Task Completion Rate." });
          return;
        }
        const rows = taskCompletionRateExplainRows(belindaTasks.data, from, to);
        res.json({ kpiName, formula, rows, from, to });
        return;
      }
      case "Workflow Compliance": {
        const workflowData = await fetchWorkflowComplianceData(from);
        if (!workflowData.connected || !workflowData.data) {
          res.status(502).json({ error: "LeadSimple isn't connected — can't load the data behind Workflow Compliance." });
          return;
        }
        const rows = workflowComplianceExplainRows(workflowData.data, from, to);
        res.json({ kpiName, formula, rows, from, to });
        return;
      }
      case "Leasing Response Time": {
        const leasingResponseTasks = await fetchLeasingResponseTasks(from);
        if (!leasingResponseTasks.connected || !leasingResponseTasks.data) {
          res.status(502).json({ error: "LeadSimple isn't connected — can't load the data behind Leasing Response Time." });
          return;
        }
        const rows = leasingResponseTimeExplainRows(leasingResponseTasks.data, from, to);
        res.json({ kpiName, formula, rows, from, to });
        return;
      }
      case "Lease Renewal Rate": {
        const now = new Date();
        const windowStart = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const windowEnd = now.toISOString().slice(0, 10);
        const renewalProcesses = await fetchLeaseRenewalProcesses();
        if (!renewalProcesses.connected || !renewalProcesses.data) {
          res.status(502).json({ error: "LeadSimple isn't connected — can't load the data behind Lease Renewal Rate." });
          return;
        }
        const rows = leaseRenewalRateExplainRows(renewalProcesses.data, windowStart, windowEnd);
        res.json({ kpiName, formula, rows });
        return;
      }
      default:
        res.status(404).json({ error: `No live formula/drill-down wired up yet for "${kpiName}".` });
    }
  } catch (err) {
    logError("GET /api/team-performance/kpi-explain failed", { kpiName, error: String(err) });
    res.status(502).json({ error: `Failed to load the data behind "${kpiName}".` });
  }
}));

// ---------------------------------------------------------------------------
// Typed figures: quarter overrides, and monthly entries for KPIs that are
// always typed (Google reviews). Needs the override permission AND the right
// to see that role. Only quarters from 2027-Q1: earlier results are closed.
const FIRST_EDITABLE_PERIOD = "2027-Q1";

const entryBodySchema = z.object({
  role: z.string().min(1).max(60),
  kpiName: z.string().min(1).max(120),
  period: z.string().regex(QUARTER_LABEL_PATTERN),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).nullable().default(null),
  value: z.number().finite().min(0).max(1_000_000),
  doorsRemoved: z.number().int().min(0).max(1000).default(0),
  reason: z.string().trim().max(500).default(""),
});

teamPerformanceRoutes.post("/api/team-performance/entries", requireLogin, requirePermission("dashboard.team_performance.view"), requirePermission(OVERRIDE_PERMISSION), asyncHandler(async (req: AuthedRequest, res) => {
  const parsed = entryBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Check the numbers entered and try again." });
    return;
  }
  const entry = parsed.data;
  if (!canViewRole(req.user!.permissions, entry.role)) {
    res.status(403).json({ error: "You don't have permission to change this role." });
    return;
  }
  if (entry.period < FIRST_EDITABLE_PERIOD || entry.period > periodToSnapshotLabel("this_quarter")) {
    res.status(400).json({ error: "Only quarters from Q1 2027 up to the current one can be changed." });
    return;
  }
  const definitions = await getKpiDefinitions("team_performance", entry.period);
  const definition = definitions.find((d) => d.role === entry.role && d.kpiName === entry.kpiName);
  if (!definition) {
    res.status(404).json({ error: "That KPI doesn't apply to that quarter." });
    return;
  }
  if (definition.entryMode === "monthly") {
    const range = quarterLabelToDateRange(entry.period);
    const thisMonth = new Date().toISOString().slice(0, 7);
    if (!entry.month || entry.month < range.from.slice(0, 7) || entry.month > range.to.slice(0, 7) || entry.month > thisMonth) {
      res.status(400).json({ error: "Pick a month in this quarter that has started." });
      return;
    }
  } else if (entry.month !== null || entry.reason === "") {
    res.status(400).json({ error: "An override needs a short reason." });
    return;
  }
  await saveEntry({
    ...entry,
    doorsRemoved: entry.role === BDM_ROLE && entry.kpiName === "Comebacks" ? entry.doorsRemoved : 0,
    enteredBy: req.user!.id,
  });
  res.json({ ok: true });
}));

teamPerformanceRoutes.delete("/api/team-performance/entries/:id", requireLogin, requirePermission("dashboard.team_performance.view"), requirePermission(OVERRIDE_PERMISSION), asyncHandler(async (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const entry = Number.isInteger(id) && id > 0 ? await getLiveEntry(id) : null;
  if (!entry) {
    res.status(404).json({ error: "That entry no longer exists." });
    return;
  }
  if (!canViewRole(req.user!.permissions, entry.role)) {
    res.status(403).json({ error: "You don't have permission to change this role." });
    return;
  }
  await removeEntry(id, req.user!.id);
  res.json({ ok: true });
}));

// Excusing an owner payout date for a cause outside our control. Same rights
// as overriding a figure. The quarter's score is recalculated straight away.
const excuseBodySchema = z.object({
  date: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/),
  reason: z.string().trim().min(1).max(500),
});

const quarterOfDate = (date: string) => `${date.slice(0, 4)}-Q${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1}`;

// The excuse is already saved by now, so a failed recalculation is reported
// rather than thrown.
async function refreshAfterExcuse(date: string): Promise<boolean> {
  try {
    await refreshPayoutKpi(quarterOfDate(date));
    return true;
  } catch (err) {
    logError("Payout figure refresh after an excuse failed", { date, error: String(err) });
    return false;
  }
}

teamPerformanceRoutes.post("/api/team-performance/payout-excuses", requireLogin, requirePermission("dashboard.team_performance.view"), requirePermission(OVERRIDE_PERMISSION), asyncHandler(async (req: AuthedRequest, res) => {
  if (!canViewRole(req.user!.permissions, BOOKKEEPER_ROLE)) {
    res.status(403).json({ error: "You don't have permission to change this role." });
    return;
  }
  const parsed = excuseBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Pick a date and type a short reason." });
    return;
  }
  const { date, reason } = parsed.data;
  if (quarterOfDate(date) < FIRST_EDITABLE_PERIOD || date > new Date().toISOString().slice(0, 10)) {
    res.status(400).json({ error: "Only payouts from 2027 up to today can be excused." });
    return;
  }
  const { from, to } = quarterLabelToDateRange(quarterOfDate(date));
  if (!(await loadPayoutRows(from, to)).some((r) => r.date === date && !r.onTime)) {
    res.status(400).json({ error: "No late or reversed payout on that date." });
    return;
  }
  await savePayoutExcuse(date, reason, req.user!.id);
  res.json({ ok: true, refreshed: await refreshAfterExcuse(date) });
}));

teamPerformanceRoutes.delete("/api/team-performance/payout-excuses/:id", requireLogin, requirePermission("dashboard.team_performance.view"), requirePermission(OVERRIDE_PERMISSION), asyncHandler(async (req: AuthedRequest, res) => {
  if (!canViewRole(req.user!.permissions, BOOKKEEPER_ROLE)) {
    res.status(403).json({ error: "You don't have permission to change this role." });
    return;
  }
  const id = Number(req.params.id);
  const date = Number.isInteger(id) && id > 0 ? await removePayoutExcuse(id, req.user!.id) : null;
  if (!date) {
    res.status(404).json({ error: "That excuse no longer exists." });
    return;
  }
  res.json({ ok: true, refreshed: await refreshAfterExcuse(date) });
}));

// The new business tracker spreadsheet, sent as the raw file. Everything on it
// is recalculated here (src/kpi/tracker.ts); the newest upload is in force.
teamPerformanceRoutes.post(
  "/api/team-performance/tracker",
  requireLogin,
  requirePermission("dashboard.team_performance.view"),
  requirePermission(OVERRIDE_PERMISSION),
  requirePermission(ALL_ROLES_PERMISSION),
  express.raw({ type: "application/octet-stream", limit: "5mb" }),
  asyncHandler(async (req: AuthedRequest, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(400).json({ error: "Choose your tracker spreadsheet (.xlsx) first." });
      return;
    }
    let parsed: ReturnType<typeof parseTracker>;
    try {
      parsed = parseTracker(readWorkbook(req.body));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "That file couldn't be read." });
      return;
    }
    await saveTrackerUpload(parsed.data, req.user!.id);
    res.json({
      properties: parsed.data.properties.length,
      upgrades: parsed.data.upgrades.length,
      reviews: parsed.data.reviews.length,
      warnings: parsed.warnings,
    });
  })
);
