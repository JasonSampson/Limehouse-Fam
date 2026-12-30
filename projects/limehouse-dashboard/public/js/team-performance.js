// Tab 2: Team Performance. Gated server-side: the page and its API need the
// Team Performance permission, and the API only returns the roles this person
// is allowed to see.

const ROLE_TAB_ORDER = [
  "Portfolio Manager",
  "Portfolio Coordinator",
  "Bookkeeping Coordinator",
  "Portfolio Associate",
  "Marketing Specialist",
  "Portfolio Support Specialist",
  "Business Development Manager",
];

// ADDED 2026-07-19, per Jason directly, pixel-sampled from the vendor's
// real screenshot (ring gauge stroke measured at rgb(192,57,43) exactly
// matching the trend bar red) — the ring gauge is rendered on a Chart.js
// canvas, not styleable via CSS, so charts.js's shared ringColorForPercent
// (used by CEO View's own ring gauges too, via LH_COLORS) can't be edited
// in place without leaking this page's color fix into CEO View. This is
// the same >=80/>=50 threshold ringColorForPercent already uses, just
// team-performance-local hex values passed explicitly into ringGaugeHtml's
// color override param instead.
function ringColorForTeamPerformance(percent) {
  if (percent >= 80) return "#3b6d11";
  if (percent >= 50) return "#d68910";
  return "#c0392b";
}

let tpRolesData = null;
let tpActiveRole = null;
// ADDED 2026-07-19, per Jason directly, against a real vendor screenshot:
// Team Performance has its OWN Q1-Q4 quarter tabs, separate from the shared
// this_month/this_quarter/etc. dropdown in the header — this page no longer
// reacts to that dropdown at all. null = "not chosen yet, let the server
// pick the real current quarter" (its default, via periodToSnapshotLabel).
let tpActiveQuarter = null;

document.addEventListener("DOMContentLoaded", () => {
  renderHeader("team");
  loadAndRender();
  window.addEventListener("lh:sync-complete", loadAndRender);
});

async function loadAndRender() {
  const content = document.getElementById("page-content");
  content.innerHTML = `<p class="loading-text">Loading…</p>`;

  try {
    const url = tpActiveQuarter
      ? `/api/team-performance/roles?quarter=${tpActiveQuarter}`
      : `/api/team-performance/roles`;
    const roles = await apiGet(url);
    tpRolesData = roles;
    tpActiveQuarter = roles.period; // server always resolves to a real "YYYY-Qn" label
    renderUnlockedView();
  } catch (err) {
    content.innerHTML = errorBanner(`Couldn't load Team Performance data: ${err.message}`);
  }
}

// "2026-Q3" -> "Q3 2026"
function formatQuarterLabel(label) {
  const [year, q] = label.split("-");
  return `${q} ${year}`;
}

// "2026-Q3" -> "Q3 '26" — short-year format, matching the vendor's own
// Quarterly Trend bar labels exactly.
function formatQuarterLabelShort(label) {
  const [year, q] = label.split("-");
  return `${q} '${year.slice(2)}`;
}

// Source-system badge text, matching the vendor's own BD/RE/LS tags.
const SOURCE_BADGE = { buildium: "BD", rent_engine: "RE", lead_simple: "LS", google: "GG" };

// KPIs with no records to open: typed figures, or not calculated yet.
// No reliable data for these in the company's systems: they come from the
// tracker spreadsheet where it covers them, or are typed in.
const KPIS_NOT_CALCULATED = new Set(["Comebacks", "Pipeline Accuracy", "Lead Response Time"]);
const KPIS_WITHOUT_DRILLDOWN = new Set(["Google Reviews Generated", "Pipeline Accuracy", "Lead Response Time"]);

// Typed figures are accepted from this quarter on (the server enforces it).
const FIRST_EDITABLE_PERIOD = "2027-Q1";

// Per-KPI short annotation shown next to the source badge — matches the
// vendor's own "trailing 12 mo" / "as of today" notes. Hardcoded per KPI
// name since these describe each KPI's fixed measurement window, not
// something derivable from the API response.
const KPI_NOTE = {
  "Lease Renewal Rate": "trailing 12 mo",
  "Days on Market": "as of today",
};

// Targets are always clean, round configured numbers (95, 70, 21, 3, ...) —
// shown with no decimals, matching the vendor exactly ("≥95%", not
// "≥95.0%"). Actual live-computed values get one decimal for percent
// (e.g. "65.2%"), matching the vendor's own displayed precision.
function formatKpiValue(value, unit, { decimals = false } = {}) {
  if (value === null) return "—";
  if (unit === "percent") return `${decimals ? value.toFixed(1) : Math.round(value)}%`;
  if (unit === "days") return `${Math.round(value)}d`;
  if (unit === "hours") return `${decimals && value < 10 ? value.toFixed(1) : Math.round(value)}h`;
  if (unit === "currency") return formatCurrency(value);
  return String(value);
}

function formatKpiTarget(k) {
  const opSymbol = k.targetOperator === ">=" ? "≥" : "≤";
  return `${opSymbol}${formatKpiValue(k.targetValue, k.unit)}`;
}

function formatKpiActual(k) {
  if (!k.hasData) return "—";
  return formatKpiValue(k.actualValue, k.unit, { decimals: true });
}

// Q1-Q4 of whatever year is currently being viewed — matches the vendor's
// own tab set exactly (always the current year's 4 quarters, no
// cross-year navigation).
function quarterTabsForYear(year) {
  const tabs = [1, 2, 3, 4].map((q) => `${year}-Q${q}`);
  // One step either side, so last year's Q4 can still be reviewed and entered
  // after January 1.
  const previous = `${Number(year) - 1}-Q4`;
  const next = `${Number(year) + 1}-Q1`;
  if (previous >= "2026-Q4") tabs.unshift(previous);
  // The first quarter of the new KPIs can be previewed before it starts.
  if (next <= currentQuarterLabel() || next === FIRST_EDITABLE_PERIOD) tabs.push(next);
  // 2026 is only for people who see all roles; the server enforces the same.
  return tpRolesData.seesHistory ? tabs : tabs.filter((label) => label >= FIRST_EDITABLE_PERIOD);
}

// "2026-09-30" -> "September 30, 2026" — full month name, matching the
// vendor's real "In progress" banner wording exactly.
function formatLongDate(isoDate) {
  const d = new Date(isoDate + "T00:00:00");
  return d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

// Full ISO instant (e.g. LeadSimple's created_at/closed_at) -> "Jun 28,
// 2026" — short month name, matching the vendor's real Lease Renewal Rate
// drill-down date format exactly (ADDED 2026-07-19, per Jason directly).
function formatShortMonthDayYear(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

// "2026-03-12" -> "03/12/2026" -- ADDED 2026-07-26, per Jason directly, for
// Reconciliation Accuracy's Last Reconciled column (his preferred format,
// not the vendor's own "YYYY-MM-DD"). Plain string slicing, not a Date
// object -- these are date-only values (StatementEndingDate) with no time
// component, so parsing through Date risks an off-by-one from timezone
// conversion.
function formatMMDDYYYY(isoDate) {
  if (!isoDate) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!match) return "—";
  const [, year, month, day] = match;
  return `${month}/${day}/${year}`;
}

// CONFIRMED against a real vendor screenshot (2026-07-26): a plain-English
// reason ("missing TaxPayerId + no insurance on file", "no insurance on
// file", "insurance expired MM/DD/YYYY") in place of a flat Yes/No
// Compliant column. `r.insuranceCurrent` is carried from the backend
// (computed against the same today-reference as `r.compliant`) rather than
// re-derived here, so this never disagrees with the row's own compliant flag.
function vendorComplianceReason(r) {
  if (r.compliant) return "Compliant";
  const reasons = [];
  if (!r.hasTaxPayerId) reasons.push("missing Tax Payer ID");
  if (r.insuranceRequired) {
    if (!r.insuranceExpirationDate) reasons.push("no insurance on file");
    else if (!r.insuranceCurrent) reasons.push(`insurance expired ${formatMMDDYYYY(r.insuranceExpirationDate)}`);
  }
  return reasons.join(" + ");
}

function renderUnlockedView() {
  const content = document.getElementById("page-content");
  const period = tpRolesData.period;
  const [periodYear] = period.split("-");
  const dateRange = { from: tpRolesData.periodStart, to: tpRolesData.periodEnd };
  const dateRangeText = formatDateRange(dateRange).toUpperCase();
  // ISO date (e.g. "2026-07-18"), matching the vendor's exact "AS OF"
  // format — per Jason directly, matching style/format precisely.
  const asOf = new Date().toISOString().slice(0, 10);

  // ADDED 2026-07-19, per Jason directly, against a real vendor
  // screenshot: periodEnd is the quarter's REAL calendar end (e.g.
  // 2026-09-30 for Q3), not clamped to today — so comparing it against
  // today's date is exactly "has this quarter actually finished yet."
  const inProgressBannerHtml = tpRolesData.periodStart > asOf
    ? `<div class="tp-in-progress-banner"><strong>Preview</strong>${formatQuarterLabel(period)} starts ${formatLongDate(tpRolesData.periodStart)}. There are no scores until then.</div>`
    : tpRolesData.periodEnd > asOf
      ? `<div class="tp-in-progress-banner"><strong>In progress</strong>${formatQuarterLabel(period)} · ${formatDateRange(dateRange)} ends ${formatLongDate(tpRolesData.periodEnd)} — data is still accumulating.</div>`
      : "";

  // Match against roleDisplayName — a genuine, code-owned role name
  // (e.g. "Portfolio Manager") from src/db/kpiRepository.ts's
  // ROLE_DISPLAY_NAMES map. The old `displayLabel` field this used to match
  // against was actually a per-KPI label ("Portfolio Occupancy Rate",
  // "Reconciliation Accuracy"), not a role name — so the match against
  // ROLE_TAB_ORDER never succeeded and every role tab silently fell back to
  // the empty state even when the API had fully correct scored data. Fixed
  // 2026-07-03 after this was caught live.
  //
  // The API now seeds every known role (including Marketing Specialist,
  // which has zero KPI definitions) so it always appears in the response
  // with an empty kpis array — no more "missing from the response entirely"
  // case to work around. Any role the API returns that ISN'T in our known
  // order still shows up, appended at the end, so nothing silently vanishes.
  const extraRoles = tpRolesData.roles
    .map((r) => r.roleDisplayName)
    .filter((name) => !ROLE_TAB_ORDER.includes(name));
  // Only roles the server sent: a hidden role gets no tab at all.
  const returned = new Set(tpRolesData.roles.map((r) => r.roleDisplayName));
  const orderedRoles = [...ROLE_TAB_ORDER.filter((name) => returned.has(name)), ...extraRoles];

  if (!tpActiveRole || !orderedRoles.includes(tpActiveRole)) {
    tpActiveRole = orderedRoles[0] || null;
  }

  content.innerHTML = `
    <div class="role-tabs" id="quarter-tabs">
      ${quarterTabsForYear(periodYear)
        .map((label) => {
          const [, q] = label.split("-");
          const text = label.startsWith(periodYear) ? q : formatQuarterLabelShort(label);
          return `<button data-quarter="${label}" class="${label === period ? "active" : ""}">${text}</button>`;
        })
        .join("")}
    </div>
    <p class="context-line">${formatQuarterLabel(period)} · ${dateRangeText} · AS OF ${asOf}</p>
    ${inProgressBannerHtml}
    <div class="role-tabs" id="role-tabs">
      ${orderedRoles
        .map((label) => {
          const role = tpRolesData.roles.find((r) => r.roleDisplayName === label);
          const isEmpty = !role || role.kpis.length === 0;
          const classes = [label === tpActiveRole ? "active" : "", isEmpty ? "role-tab-disabled" : ""]
            .filter(Boolean)
            .join(" ");
          return `<button data-role="${label}" class="${classes}">${label}</button>`;
        })
        .join("")}
    </div>
    <div id="role-detail"></div>
  `;

  // Footer text is quarter-specific here, matching the vendor's own footer
  // exactly ("Limehouse PM · Team Performance · Q1 2026 · Jan 1 – Mar 31,
  // 2026") — per Jason directly, unlike the other two tabs' static footer.
  const footerEl = document.getElementById("app-footer");
  if (footerEl) footerEl.textContent = `Limehouse PM · Team Performance · ${formatQuarterLabel(period)} · ${formatDateRange({ from: tpRolesData.periodStart, to: tpRolesData.periodEnd })}`;

  document.querySelectorAll("#quarter-tabs button").forEach((btn) => {
    btn.addEventListener("click", () => {
      tpActiveQuarter = btn.dataset.quarter;
      loadAndRender();
    });
  });

  document.querySelectorAll("#role-tabs button").forEach((btn) => {
    btn.addEventListener("click", () => {
      tpActiveRole = btn.dataset.role;
      renderUnlockedView();
    });
  });

  // Portfolios with more than ~3 roles overflow this row on a phone screen
  // (confirmed directly: 5 roles at 375px width, only 2.5 fit) — it already
  // scrolls horizontally (.role-tabs has overflow-x:auto), but with nothing
  // showing there's more to swipe to, "Marketing Specialist" and beyond
  // were invisible and easy to never discover. has-overflow (see
  // dashboard.css) fades the right edge only when there's actually
  // something to scroll to, not on every portfolio regardless of role
  // count.
  const roleTabsEl = document.getElementById("role-tabs");
  if (roleTabsEl) {
    roleTabsEl.classList.toggle("has-overflow", roleTabsEl.scrollWidth > roleTabsEl.clientWidth);
  }

  renderRoleDetail(tpActiveRole);
}

// REBUILT 2026-07-19, per Jason directly, against a real vendor
// screenshot: this used to render a single bar for whatever quarter was
// active, with a hardcoded "trend builds over time" placeholder — the
// vendor's real chart shows multiple real bars, one per quarter that
// actually has scored data, color-coded by that quarter's overall score
// band. A quarter with no snapshot data yet is skipped entirely rather
// than drawn as a fake empty bar (same "honest about missing data"
// pattern already used for individual KPIs on this page).
function trendBarBandClass(percentOfMax) {
  if (percentOfMax >= 99.95) return "quarterly-trend-bar-best";
  if (percentOfMax >= 66.65) return "quarterly-trend-bar-better";
  if (percentOfMax >= 33.25) return "quarterly-trend-bar-good";
  return "quarterly-trend-bar-red";
}

function renderQuarterlyTrend(role) {
  const quartersWithData = (role.trend || []).filter((t) => t.hasData);
  const barsHtml = quartersWithData
    .map((t) => {
      // 106px = the vendor's own real 100% TRACK height, pixel-measured
      // directly from a real screenshot (ADDED 2026-07-19, per Jason
      // directly). The vendor's bar isn't a bare floating bar — it's a
      // "percent full" style: a fixed-height light-gray track representing
      // the full 0-100% range, with a colored fill rising from the bottom
      // to the score's percent. Confirmed by pixel-sampling a visible gray
      // track strip directly above the vendor's real orange/red fills.
      const heightPx = Math.max(8, Math.round((t.percentOfMax / 100) * 106));
      return `
        <div class="quarterly-trend-bar-col">
          <span class="quarterly-trend-bar-amount">${t.percentOfMax.toFixed(0)}%</span>
          <div class="quarterly-trend-bar-track">
            <div class="quarterly-trend-bar ${trendBarBandClass(t.percentOfMax)}" style="height:${heightPx}px;"></div>
          </div>
          <span class="quarterly-trend-bar-label">${formatQuarterLabelShort(t.period)}${isNoBonusRole(role) ? "" : `<br>${formatCurrency(t.totalPayoutUsd)}`}</span>
        </div>
      `;
    })
    .join("");

  const note = quartersWithData.length
    ? "Each bar is a real scored quarter — height and color reflect that quarter's overall score."
    : "Trend builds as each quarter is captured — the next scored quarter will appear here so you can compare progress over time.";

  return `
    <div class="quarterly-trend-card">
      <p class="section-title" style="margin-bottom:6px;">Quarterly Trend</p>
      <div class="quarterly-trend-bars">${barsHtml}</div>
      <p class="quarterly-trend-note">${note}</p>
    </div>
  `;
}

function renderRoleDetail(roleDisplayName) {
  const detailEl = document.getElementById("role-detail");
  const role = tpRolesData.roles.find((r) => r.roleDisplayName === roleDisplayName);

  if (!role) {
    detailEl.innerHTML = `
      <div class="empty-state">
        <strong>No role is shared with you yet.</strong>
        Ask your administrator to check your role's Team Performance box in LimeHQ.
      </div>
    `;
    return;
  }

  if (role.kpis.length === 0) {
    // CORRECTED 2026-07-27, per Jason directly: this shared empty state
    // covers any zero-KPI role, including Marketing Specialist, which
    // isn't hired yet -- the old "Hired" wording overstated reality for
    // an open position. Neither this claims nor rules out hire status.
    detailEl.innerHTML = `
      <div class="empty-state">
        <strong>No accountability KPIs configured yet.</strong>
        Bonus structure to be established once this role's KPIs are defined.
      </div>
    `;
    return;
  }

  const ringCanvasId = `overall-score-ring-${roleDisplayName.replace(/\W+/g, "")}`;
  // From 2027 each KPI carries its own dollar amount; earlier quarters split
  // the role total evenly, so any KPI's perKpiMax is the role-level figure.
  const ownAmounts = new Set(role.kpis.map((k) => k.perKpiMax)).size > 1 || role.kpis.some((k) => k.definition);
  const perKpiMax = role.kpis[0]?.perKpiMax ?? 0;
  const noBonus = isNoBonusRole(role);
  const onTarget = role.kpis.filter((k) => k.hasData && k.band === "best").length;
  const period = tpRolesData.period;
  const currentQuarter = currentQuarterLabel();
  const editable = tpRolesData.canOverride && period >= FIRST_EDITABLE_PERIOD && period <= currentQuarter;

  const summaryLine = ownAmounts
    ? `Scored on ${role.scoredKpiCount} of ${role.kpis.filter((k) => k.perKpiMax > 0).length} paid KPIs with data`
    : `Score: ${role.totalScorePoints}/${role.maxScorePoints} (${Math.round(role.percentOfMax)}%) · ${role.originalKpiCount} KPIs × ${formatCurrency(perKpiMax)} max each`;

  const legendHtml = ownAmounts
    ? ""
    : `
    <div class="legend-row">
      <span class="legend-row-item"><span class="legend-dot band-best"></span>Best (3) = met target → ${formatCurrency(perKpiMax)}</span>
      <span class="legend-row-item"><span class="legend-dot band-better"></span>Better (2) = within 10% → ${formatCurrency((perKpiMax * 2) / 3)}</span>
      <span class="legend-row-item"><span class="legend-dot band-good"></span>Good (1) = within 20% → ${formatCurrency(perKpiMax / 3)}</span>
      <span class="legend-row-item"><span class="legend-dot band-red"></span>Red (0) = missed &gt;20% → $0</span>
    </div>`;

  detailEl.innerHTML = `
    <div class="role-detail-top">
      ${ringGaugeHtml({ canvasId: ringCanvasId, percent: role.percentOfMax, size: 84, color: ringColorForTeamPerformance(role.percentOfMax), label: tpRolesData.periodStart > new Date().toISOString().slice(0, 10) || (noBonus && !role.scoredKpiCount) ? "—" : undefined })}
      <div class="role-detail-top-text">
        <p class="role-name-heading">${escapeHtml(roleDisplayName)}</p>
        <p class="role-summary-line" style="margin-bottom:0;">${role.kpis.length} accountability KPIs · ${
          noBonus
            ? BONUS_NOT_SET_ROLES.has(role.role)
              ? "quarterly bonus amount not set yet"
              : "reviewed at year end, no quarterly bonus"
            : `$${formatNumber(role.maxBonusUsd)} max quarterly bonus`
        }</p>
      </div>
    </div>

    ${renderQuarterlyTrend(role)}
    ${renderTrackerUpload(role)}

    <table class="kpi-table">
      <thead>
        <tr>
          <th>KPI</th>
          <th>Target</th>
          <th>Actual</th>
          <th>Score</th>
          ${noBonus ? "" : "<th>Payout</th>"}
        </tr>
      </thead>
      <tbody>
        ${role.kpis.map((k, i) => renderKpiRow(k, i, editable, noBonus)).join("")}
      </tbody>
    </table>

    <div class="bonus-summary">
      <p class="section-title" style="margin-bottom:6px;">${noBonus ? "This Quarter" : "Quarterly Bonus Estimate"}</p>
      <p class="role-summary-line">${noBonus ? `${role.scoredKpiCount} of ${role.kpis.length} KPIs have data` : summaryLine}</p>
      <div class="big-row">
        <span class="big">${noBonus ? role.scoredKpiCount ? `${onTarget} of ${role.scoredKpiCount}` : "—" : formatCurrency(role.totalPayoutUsd)}</span>
        <span style="font-size:14px;color:var(--text-muted);font-weight:600;">${noBonus ? "on target" : `of ${formatCurrency(role.maxBonusUsd)} max`}</span>
      </div>
    </div>
    ${legendHtml}
  `;

  wireKpiNameClicks();
  wireEntryButtons(role);
  wireTrackerUpload();
}

// Kept between redraws so the result of an upload stays on screen.
let trackerMessage = "";

function renderTrackerUpload(role) {
  if (role.role !== "business_development_manager" || !tpRolesData.canUpload) return "";
  const uploadedAt = role.kpis.find((k) => k.sheet)?.sheet.uploadedAt;
  const status = uploadedAt
    ? `Spreadsheet figures as of ${formatShortMonthDayYear(uploadedAt)}.`
    : "No spreadsheet figures for this quarter yet.";
  return `
    <div class="tracker-upload">
      <button type="button" class="entry-save" id="tracker-button">Upload tracker</button>
      <input type="file" id="tracker-file" accept=".xlsx" hidden>
      <span class="kpi-typed">${status}</span>
      <div class="tracker-result" role="status">${trackerMessage}</div>
    </div>`;
}

function wireTrackerUpload() {
  const button = document.getElementById("tracker-button");
  const input = document.getElementById("tracker-file");
  if (!button || !input) return;
  button.addEventListener("click", () => input.click());
  input.addEventListener("change", async () => {
    const file = input.files[0];
    if (!file) return;
    button.disabled = true;
    button.textContent = "Uploading…";
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error("That file is too big to be the tracker.");
      const res = await fetch("/api/team-performance/tracker", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/octet-stream" },
        body: file,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "The upload failed.");
      const summary = `Read ${body.properties} properties, ${body.upgrades} plan upgrades and ${body.reviews} reviews.`;
      trackerMessage = [summary, ...body.warnings].map((line) => `<div>${escapeHtml(line)}</div>`).join("");
    } catch (err) {
      trackerMessage = `<div class="entry-error">${escapeHtml(err.message)}</div>`;
    }
    await loadAndRender();
  });
}

function doorsTakenOff(roleDisplayName) {
  const role = tpRolesData.roles.find((r) => r.roleDisplayName === roleDisplayName);
  return role?.kpis.find((k) => k.kpiName === "Comebacks")?.override?.doorsRemoved ?? 0;
}

const BONUS_NOT_SET_ROLES = new Set(["portfolio_assistant"]);

// From 2027 a role may carry no bonus at all; its KPIs inform a year-end review.
function isNoBonusRole(role) {
  return role.kpis.length > 0 && role.maxBonusUsd === 0 && role.kpis.some((k) => k.definition);
}

// Everything that moves each figure, shown on the KPI itself. These describe
// src/kpi/portfolioCoordinator.ts: change the two together.
const KPI_AFFECTS = {
  "Portfolio Manager": {
    "Portfolio Occupancy Rate": [
      "A unit is occupied when Buildium shows an active lease with a tenant on it.",
      "Counted like the Dashboard tile: only properties active in Buildium, less any on its list of owners leaving.",
      "It is the figure as of the last refresh. A finished quarter keeps its last one.",
    ],
    "Lease Renewal Rate": [
      "Lease renewal files in LeadSimple opened in the last 12 months.",
      "Lease Renewed counts as renewed. Relisting, selling, leaving management and non-renewal count against.",
      "Files still at Upcoming or Send Lease aren't counted yet.",
    ],
    "Owner Retention": [
      "An owner is gone once none of their properties is active in Buildium. Co-owners count as one.",
      "An owner who arrived in the last 12 months isn't compared yet.",
      "A sale doesn't count: move the property's renewal file to \"Owner Selling Property\" in LeadSimple.",
      "The leaving date is the management agreement end date in Buildium. If that is blank, a date you've given for the property, or else the last lease's end date. So fill in the end date before making a property inactive.",
      "A property that never had a lease can't be dated, so its owner isn't counted either way.",
      "A finished quarter keeps its last figure, so record sales and end dates before the quarter ends.",
    ],
    "Days on Market": [
      "Starts on the listing date in Buildium. Re-listing the same vacancy doesn't restart it.",
      "Stops on the day the new lease is entered in Buildium, so enter it when it is signed.",
      "The average is rounded up to a whole day.",
      "A home must be listed in Buildium to count.",
    ],
    "Delinquency Rate": [
      "Recorded on the 30th of each month (the last day of February), using the last refresh that day. It is not changed afterwards.",
      "Counts what is still unpaid from the last 30 days. Older balances aren't counted.",
      "Enter payments in Buildium by 6 PM Eastern that day to be sure they count.",
    ],
    "Google Reviews Generated": [
      "Rows on the tracker's Google Reviews tab with \"Portfolio Manager\" as the role, counted by review date.",
      "Updates when the tracker is uploaded on the Business Development Manager tab.",
      "A finished month with none listed counts as 0.",
      "A number typed here for a month replaces the tracker's number for that month.",
      "Judged on the quarter's total.",
    ],
  },
  "Portfolio Support Specialist": {
    "Task Completion Rate": [
      "Every LeadSimple task assigned to the specialist, except emails LeadSimple sends by itself.",
      "On time means ticked on or before the due date. A task counts once its due date arrives.",
      "Overdue and still open is late.",
      "Urgent, high-priority and routine response times (2, 24 and 48 hours) can't be checked: LeadSimple has no priority on tasks.",
      "Skipped tasks and tasks with no due date aren't counted.",
      "The due date LeadSimple shows now is the one used, so moving it changes the result.",
    ],
    "Overdue Tasks at Month-End": [
      "Tasks due before the month's last business day and not ticked by the end of it.",
      "Saved at the first refresh after that day, and not changed afterwards. Until then, a task reassigned, skipped or moved later drops off.",
      "Counts whoever the task is assigned to when the month is saved.",
      "A task due on the last business day itself isn't overdue yet.",
      "The three month-ends are added together. A task still open at two of them counts twice.",
      "Only tasks due on or after January 1, 2027 count. One nobody has changed in about nine months may be missed.",
      "Skipped tasks, tasks with no due date and LeadSimple's own emails aren't counted.",
      "Shows nothing until the first month has closed.",
    ],
    "Google Reviews Generated": [
      "Rows on the tracker's Google Reviews tab with \"Portfolio Support Specialist\" as the role, counted by review date.",
      "Updates when the tracker is uploaded on the Business Development Manager tab.",
      "A finished month with none listed counts as 0.",
      "A number typed here for a month replaces the tracker's number for that month.",
      "Judged on the quarter's total.",
    ],
  },
  "Portfolio Coordinator": {
    "Applicant Response Timeliness": [
      "The clock starts when the application arrives in LeadSimple and stops at the first email ticked done on the file, whoever sends it.",
      "Only emails count. Calls and texts don't show.",
      "Over 24 hours is late. Weekends and federal holidays don't count.",
      "A file closed within 24 hours with no email isn't counted.",
    ],
    "Application Processing Time": [
      "The clock starts when the application arrives. If the file gets an \"Application Complete Now?\" task, it starts when that task is ticked.",
      "If that task is never ticked and the file isn't sent on, the application isn't counted.",
      "The clock stops when the \"Applicant - Approved or Denied?\" task opens for the Portfolio Manager.",
      "Weekends and federal holidays don't count.",
      "Still open after 48 hours: counts its hours so far.",
      "Applicant Unresponsive, never sent to the Portfolio Manager: not counted. These are listed when you open this KPI.",
      "Closed any other way without reaching the Portfolio Manager: counts if it was closed after 48 hours.",
      "Renaming either task in LeadSimple would stop this working.",
    ],
    "Renewal Offer Timeliness": [
      "The offer is due 90 days before the lease ends. It counts as sent when the \"Review and Send Offer Letter and Renewal Lease\" task is ticked.",
      "89 days ahead or less is late. An offer still not sent after its due date is late.",
      "Each offer counts in the quarter it was due, or as soon as it's sent if that's earlier in the same quarter.",
      "Not counted: a file closed as owner selling, relisting or leaving on or before the due date.",
      "Not counted: an Owner/Tenant Non-Renewal with no offer sent.",
    ],
    "Task Completion Rate": [
      "To-do and process tasks assigned to assistant@limehousepm.com. Emails and calls aren't counted.",
      "On time means ticked on or before the due date. A task counts once its due date arrives.",
      "Overdue and still open is late.",
      "Skipped tasks and tasks with no due date aren't counted.",
      "The due date LeadSimple shows now is the one used, so moving it changes the result.",
    ],
    "Google Reviews Generated": [
      "Rows on the tracker's Google Reviews tab with \"Portfolio Coordinator\" as the role, counted by review date.",
      "Updates when the tracker is uploaded on the Business Development Manager tab.",
      "A finished month with none listed counts as 0.",
      "A number typed here for a month replaces the tracker's number for that month.",
      "Judged on the quarter's total.",
    ],
  },
  "Portfolio Associate": {
    "Showings Completed as Scheduled": [
      "Accompanied showings in RentEngine under the associate's name, by the date scheduled. Self-guided ones aren't counted.",
      "A showing the associate cancels counts against it, whatever the reason.",
      "One property at one time is one showing, however many renters are booked. A different time the same day is another showing.",
      "It counts as completed if any of those renters was shown, otherwise against if the associate cancelled any of them.",
      "Not counted: a renter cancelling or not turning up, or someone else cancelling.",
      "The name RentEngine records as having cancelled is the one judged.",
      "A past showing RentEngine still shows as scheduled isn't counted.",
    ],
    "Inquiry Response": [
      "Counts inquiries from someone who wrote or called. One with no message or call from the renter isn't counted.",
      "The reply is due by the end of the next business day. Weekends and federal holidays don't count.",
      "A reply is a message a team member types in RentEngine, a call made from RentEngine (even if the renter doesn't pick up), or a renter's call that a person answers. A voicemail isn't an answer.",
      "Blocklisted contacts aren't counted.",
      "RentEngine's automatic replies don't count.",
      "Replies from the office phone, a cell phone or Outlook don't show.",
      "Only the first message or call on each inquiry is timed. A renter who first writes more than two weeks after inquiring isn't counted.",
    ],
    "New-Management & Move-In Inspections": [
      "Move In Process tasks with \"Move In Inspection\" in the name, and Property Onboarding tasks with \"inspection\" in the name.",
      "A new-management inspection applies only when taking over a property with a tenant already in place.",
      "On time means ticked on or before the task's due date, so the due date should be the inspection date.",
      "An inspection with no task in those processes isn't counted. A task typed in outside them isn't either.",
      "Counts these tasks whoever they're assigned to.",
      "Skipped tasks aren't counted. Renaming the tasks would stop this working.",
    ],
    "Resident Inspect Orders": [
      "Tasks with \"Resident Inspect\" in the name, except report follow-ups.",
      "Ticking the task means the inspection was ordered. On time means ticked on or before its due date.",
      "An inspection with no LeadSimple task isn't counted.",
      "Counts these tasks whoever they're assigned to.",
      "Skipped tasks and tasks with no due date aren't counted.",
      "The due date LeadSimple shows now is the one used, so moving it changes the result.",
    ],
    "Task Completion Rate": [
      "Every LeadSimple task assigned to the associate, except emails LeadSimple sends by itself.",
      "On time means ticked on or before the due date. A task counts once its due date arrives.",
      "Overdue and still open is late.",
      "Urgent and high-priority response times can't be checked: LeadSimple has no priority on tasks.",
      "Skipped tasks and tasks with no due date aren't counted.",
      "The due date LeadSimple shows now is the one used, so moving it changes the result.",
    ],
    "Google Reviews Generated": [
      "Rows on the tracker's Google Reviews tab with \"Portfolio Associate\" as the role, counted by review date.",
      "Updates when the tracker is uploaded on the Business Development Manager tab.",
      "A finished month with none listed counts as 0.",
      "A number typed here for a month replaces the tracker's number for that month.",
      "Judged on the quarter's total.",
    ],
  },
};

function renderKpiAffects(kpiName) {
  const lines = KPI_AFFECTS[tpActiveRole]?.[kpiName];
  if (!lines) return "";
  const items = lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("");
  return `<details class="kpi-affects"><summary>What affects this</summary><ul>${items}</ul></details>`;
}

function renderKpiRow(k, index, editable, noBonus) {
  const badges = k.sourceSystem.map((source) => `<span class="kpi-badge">${SOURCE_BADGE[source] ?? escapeHtml(source)}</span>`).join("");
  const note = KPI_NOTE[k.kpiName] && !k.definition ? `<span class="kpi-note">${KPI_NOTE[k.kpiName]}</span>` : "";
  // 1099s are marked by hand from 2027, so there are no records to open.
  // Nor is there anything to open for a quarter that hasn't started.
  const notStarted = tpRolesData.periodStart > new Date().toISOString().slice(0, 10);
  const name = notStarted || KPIS_WITHOUT_DRILLDOWN.has(k.kpiName) || (k.definition && k.kpiName === "1099 Compliance")
    ? `<span class="kpi-name">${escapeHtml(k.kpiName)}</span>`
    : `<span class="kpi-name-link" data-kpi-name="${escapeHtml(k.kpiName)}">${escapeHtml(k.kpiName)} ›</span>`;
  const definition = k.definition
    ? `<div class="kpi-definition">${escapeHtml(k.definition)}</div>${renderKpiAffects(k.kpiName)}`
    : "";
  const steps = k.paySteps
    ? `<div class="kpi-steps">${k.paySteps
        .map((step) => `${k.targetOperator === ">=" ? `${step.at}+` : step.at} = ${formatCurrency(step.usd)}`)
        .join(" · ")}</div>`
    : "";
  const band = k.hasData ? k.band : "none";
  const actualClass = k.hasData ? `actual-${k.band}` : "";
  const payout = k.definition && k.perKpiMax === 0 ? "No bonus" : k.hasData ? formatCurrency(k.payoutUsd) : "—";

  return `
    <tr>
      <td>
        ${name}<br>
        ${badges}${note}
        ${definition}${steps}
        <span class="kpi-band-dot band-${band}">●</span><span class="kpi-band-dot band-${band}">●</span>
      </td>
      <td data-label="Target">${formatKpiTarget(k)}</td>
      <td data-label="Actual" class="${actualClass}">${formatKpiActual(k)}${renderTypedFigures(k, index, editable)}</td>
      <td data-label="Score">${scorePill(k)}</td>
      ${noBonus ? "" : `<td data-label="Payout" class="${actualClass}">${payout}</td>`}
    </tr>
  `;
}

// Points only mean something where pay follows the percent-of-target bands:
// dollar steps are paid in full, in part or not at all, and a KPI with no
// bonus is simply on or off target.
function scorePill(k) {
  const unpaid = k.definition && k.perKpiMax === 0;
  if (!k.hasData || (!k.paySteps && !unpaid)) return bandPill(k.band, k.hasData, k.scorePoints);
  const label = unpaid
    ? k.band === "best" ? "On target" : "Off target"
    : k.payoutUsd <= 0 ? "Missed" : k.payoutUsd >= k.perKpiMax ? "Full" : "Partial";
  return `<span class="band-pill band-${k.band}">${label}</span>`;
}

// Whatever a person typed under the number, always labeled as typed.
function renderTypedFigures(k, index, editable) {
  const doorsOff =
    k.kpiName === "New Doors Signed" ? doorsTakenOff(tpActiveRole) : k.override?.doorsRemoved ?? 0;
  const doorsNote =
    doorsOff > 0 && (k.kpiName !== "New Doors Signed" || !k.override)
      ? `<div class="kpi-typed">${doorsOff} doors taken off${k.kpiName === "Comebacks" ? " New Doors" : " for comebacks"}</div>`
      : "";
  const markByHand =
    k.definition && k.kpiName === "1099 Compliance" && !k.override
      ? `<div class="kpi-typed">Mark it once sent: 100 means all were sent on time</div>`
      : "";
  const notCalculated =
    KPIS_NOT_CALCULATED.has(k.kpiName) && !k.override && !k.sheet
      ? `<div class="kpi-typed">${
          k.kpiName === "Comebacks"
            ? "Comes from your tracker, or enter it by hand"
            : "Not calculated yet; enter it by hand"
        }</div>`
      : "";
  // Where the number came from, with what the company's systems show beside it.
  const sheetNote =
    k.sheet && !k.override && k.entryMode !== "monthly"
      ? `<div class="kpi-typed">From your tracker${
          k.pulledValue === null ? "" : `; systems show ${formatKpiValue(k.pulledValue, k.unit, { decimals: true })}`
        }</div>`
      : "";

  if (k.entryMode === "monthly") {
    const months = k.monthlyEntries
      .map(
        (e) => `<div class="kpi-typed">${formatMonthName(e.month)}: ${e.value}${
          editable ? ` <button class="kpi-link-button" data-remove-entry="${e.id}">remove</button>` : ""
        }</div>`
      )
      .join("");
    const fromSheet = (k.sheet?.months ?? [])
      .filter((m) => !k.monthlyEntries.some((e) => e.month === m.month))
      .map((m) => `<div class="kpi-typed">${formatMonthName(m.month)}: ${m.value} (tracker)</div>`)
      .join("");
    const add = editable ? `<button class="kpi-link-button" data-add-entry="${index}">Enter a month</button>` : "";
    return fromSheet + months + add;
  }
  if (k.override) {
    const pulled =
      k.pulledValue === null ? "" : `<div class="kpi-typed">Pulled: ${formatKpiValue(k.pulledValue, k.unit, { decimals: true })}</div>`;
    return `
      <div class="kpi-typed"><span class="kpi-overridden">${k.pulledValue === null ? "entered" : "overridden"}</span> ${escapeHtml(k.override.reason)}</div>
      ${pulled}${doorsNote}
      ${
        editable
          ? `<button class="kpi-link-button" data-add-entry="${index}">change</button>
             <button class="kpi-link-button" data-remove-entry="${k.override.id}">${k.pulledValue === null ? "remove" : "remove override"}</button>`
          : ""
      }`;
  }
  const override = editable ? `<div><button class="kpi-link-button" data-add-entry="${index}">Override</button></div>` : "";
  return sheetNote + doorsNote + notCalculated + markByHand + override;
}

function currentQuarterLabel() {
  const now = new Date();
  return `${now.getUTCFullYear()}-Q${Math.floor(now.getUTCMonth() / 3) + 1}`;
}

// "2027-02" -> "February"
function formatMonthName(month) {
  return new Date(`${month}-15T00:00:00`).toLocaleDateString("en-US", { month: "long" });
}

// Months of the shown quarter that have started.
function monthsInShownQuarter() {
  const year = Number(tpRolesData.period.slice(0, 4));
  const first = (Number(tpRolesData.period.slice(-1)) - 1) * 3 + 1;
  const thisMonth = new Date().toISOString().slice(0, 7);
  return [0, 1, 2].map((i) => `${year}-${String(first + i).padStart(2, "0")}`).filter((m) => m <= thisMonth);
}

function wireEntryButtons(role) {
  document.querySelectorAll("[data-add-entry]").forEach((button) => {
    button.addEventListener("click", () => openEntryModal(role, role.kpis[Number(button.dataset.addEntry)]));
  });
  document.querySelectorAll("[data-remove-entry]").forEach((button) => {
    button.addEventListener("click", async () => {
      // These figures affect pay, so one stray click shouldn't remove one.
      if (!button.dataset.confirming) {
        button.dataset.confirming = "yes";
        button.textContent = "click again to remove";
        return;
      }
      button.disabled = true;
      try {
        await apiDelete(`/api/team-performance/entries/${button.dataset.removeEntry}`);
        await loadAndRender();
      } catch (err) {
        button.disabled = false;
        button.insertAdjacentHTML("afterend", ` <span class="kpi-typed">${escapeHtml(err.message)}</span>`);
      }
    });
  });
}

// A new entry replaces the earlier one, so ask for the quarter total, not an
// amount to add.
function entryValueLabel(kpi) {
  if (kpi.entryMode === "monthly") return "Count for that month";
  if (kpi.kpiName === "Comebacks") return "Total comebacks this quarter (replaces any earlier entry)";
  if (kpi.kpiName === "New Doors Signed") return "Final doors for the quarter, after any comebacks";
  if (kpi.unit === "percent") return "Percent for the quarter (0-100)";
  return "Number for the quarter";
}

function openEntryModal(role, kpi) {
  closeDrillDownModal();
  const monthly = kpi.entryMode === "monthly";
  const comebacks = kpi.kpiName === "Comebacks";
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  overlay.id = "drill-down-overlay";
  overlay.innerHTML = `
    <div class="modal-panel">
      <div class="modal-header">
        <div class="modal-heading">
          <span class="modal-title">${monthly ? "Enter" : "Override"} ${escapeHtml(kpi.kpiName)}</span>
          <span class="modal-subtitle">${escapeHtml(role.roleDisplayName)} · ${formatQuarterLabel(tpRolesData.period)}</span>
        </div>
        <button class="modal-close" aria-label="Close">&times;</button>
      </div>
      <form class="modal-body entry-form">
        ${
          monthly
            ? `<label>Month<select name="month">${monthsInShownQuarter()
                .map((m) => `<option value="${m}">${formatMonthName(m)}</option>`)
                .join("")}</select></label>`
            : ""
        }
        <label>${entryValueLabel(kpi)}<input name="value" type="number" min="0" step="any" required></label>
        ${comebacks ? `<label>Total doors to take off New Doors<input name="doorsRemoved" type="number" min="0" step="1" value="0" required></label>` : ""}
        <label>${monthly ? "Note (optional)" : "Reason"}<input name="reason" type="text" maxlength="500" ${monthly ? "" : "required"}></label>
        <p class="kpi-typed entry-replaces"></p>
        <p class="entry-error" role="alert"></p>
        <button type="submit" class="entry-save">Save</button>
      </form>
    </div>
  `;
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeDrillDownModal();
  });
  overlay.querySelector(".modal-close").addEventListener("click", closeDrillDownModal);
  const form = overlay.querySelector("form");
  const showExisting = () => {
    const existing = monthly ? kpi.monthlyEntries.find((entry) => entry.month === form.elements.month.value) : kpi.override;
    form.elements.value.value = existing ? existing.value : "";
    form.elements.reason.value = existing ? existing.reason : "";
    if (comebacks) form.elements.doorsRemoved.value = existing ? existing.doorsRemoved : 0;
    form.querySelector(".entry-replaces").textContent = existing ? `Saving replaces the ${existing.value} already entered.` : "";
  };
  if (monthly) {
    const months = monthsInShownQuarter();
    const open = months.filter((m) => !kpi.monthlyEntries.some((entry) => entry.month === m));
    form.elements.month.value = (open.length ? open : months)[(open.length ? open : months).length - 1];
    form.elements.month.addEventListener("change", showExisting);
  }
  showExisting();
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = new FormData(e.target);
    const save = e.target.querySelector(".entry-save");
    save.disabled = true;
    try {
      await apiPost("/api/team-performance/entries", {
        role: role.role,
        kpiName: kpi.kpiName,
        period: tpRolesData.period,
        month: monthly ? data.get("month") : null,
        value: Number(data.get("value")),
        doorsRemoved: comebacks ? Number(data.get("doorsRemoved")) : 0,
        reason: data.get("reason") || "",
      });
      closeDrillDownModal();
      await loadAndRender();
    } catch (err) {
      save.disabled = false;
      e.target.querySelector(".entry-error").textContent = err.message;
    }
  });
  document.body.appendChild(overlay);
}

// Column definitions per KPI — different KPIs show different underlying
// record shapes (units, leases, vendors, bank accounts, transactions).
const BOOKKEEPING_EXPLAIN_COLUMNS = {
  reconciliationDays: [
    { label: "Day", render: (r) => formatMMDDYYYY(r.date) },
    { label: "Account", key: "accountName" },
    { label: "Reconciled through", render: (r) => (r.reconciledThrough ? formatMMDDYYYY(r.reconciledThrough) : "never") },
    { label: "Current", render: (r) => (r.isCurrent ? "yes" : "no") },
  ],
  "Invoice Processing Time": [
    { label: "Vendor", key: "vendor" },
    { label: "Due", render: (r) => formatMMDDYYYY(r.dueDate) },
    { label: "Paid", render: (r) => (r.paidDate ? formatMMDDYYYY(r.paidDate) : "not paid") },
    { label: "Days after due", key: "daysAfterDue" },
    { label: "On time", render: (r) => (r.onTime ? "yes" : "no") },
  ],
  "Owner Disbursement Timeliness": [
    { label: "Property", key: "address" },
    { label: "Sent", render: (r) => formatMMDDYYYY(r.date) },
    { label: "Amount", render: (r) => formatCurrency(r.amount) },
    { label: "Round", key: "round" },
    { label: "On time", render: (r) => (r.excused ? `excused: ${r.excused}` : r.onTime ? "yes" : "no") },
  ],
};

// Portfolio Coordinator records, named by the server in result.columns.
const coordinatorApplicationColumns = (doneLabel) => [
  { label: "Application", key: "name" },
  { label: "Received", render: (r) => formatShortMonthDayYear(r.startedAt) },
  { label: doneLabel, render: (r) => (r.doneAt ? formatShortMonthDayYear(r.doneAt) : r.excluded ? "unresponsive" : "not yet") },
  { label: "Hours", key: "hours" },
  { label: "On time", render: (r) => (r.excluded ? "not counted" : r.onTime ? "yes" : "no") },
];
Object.assign(BOOKKEEPING_EXPLAIN_COLUMNS, {
  coordinatorResponse: coordinatorApplicationColumns("Emailed"),
  coordinatorProcessing: coordinatorApplicationColumns("To manager"),
  coordinatorRenewals: [
    { label: "Property", key: "name" },
    { label: "Lease ends", render: (r) => formatMMDDYYYY(r.leaseEnd) },
    { label: "Offer due", render: (r) => formatMMDDYYYY(r.offerBy) },
    { label: "Offer sent", render: (r) => (r.offerSentDate ? formatMMDDYYYY(r.offerSentDate) : "not sent") },
    { label: "On time", render: (r) => (r.onTime ? "yes" : "no") },
  ],
  coordinatorTasks: [
    { label: "Task", key: "description" },
    { label: "Process", key: "processName" },
    { label: "Due", render: (r) => formatMMDDYYYY(r.dueDate) },
    { label: "Done", render: (r) => (r.completedDate ? formatMMDDYYYY(r.completedDate) : "not yet") },
    { label: "On time", render: (r) => (r.onTime ? "yes" : "no") },
  ],
});

// Portfolio Support Specialist: tasks overdue when a month closed. Its other
// task list uses coordinatorTasks.
Object.assign(BOOKKEEPING_EXPLAIN_COLUMNS, {
  supportOverdue: [
    { label: "Month-end", render: (r) => formatMMDDYYYY(r.monthEnd) },
    { label: "Task", key: "description" },
    { label: "Process", key: "processName" },
    { label: "Due", render: (r) => formatMMDDYYYY(r.dueDate) },
    { label: "Done", render: (r) => (r.completedDate ? formatMMDDYYYY(r.completedDate) : "not yet") },
  ],
});

// Portfolio Manager records.
Object.assign(BOOKKEEPING_EXPLAIN_COLUMNS, {
  managerOccupancy: [
    { label: "Property", render: (r) => r.propertyAddress ?? "—" },
    { label: "Unit", render: (r) => r.unitNumber ?? "—" },
    { label: "Occupied", render: (r) => (r.occupied ? "yes" : "no") },
  ],
  managerRenewals: [
    { label: "Property", key: "address" },
    { label: "File opened", render: (r) => formatShortMonthDayYear(r.createdAt) },
    { label: "Stage", key: "stage" },
    { label: "Renewed", render: (r) => (r.renewed ? "yes" : "no") },
  ],
  managerRetention: [
    { label: "Owner", key: "owner" },
    { label: "Property", key: "properties" },
    { label: "Left", render: (r) => formatMMDDYYYY(r.leftDate) },
    { label: "Reason", key: "reason" },
    { label: "Counts", render: (r) => (r.status === "sold" ? "not counted" : "against") },
  ],
  managerDays: [
    { label: "Property", key: "address" },
    { label: "Listed", render: (r) => (r.listedDate ? formatMMDDYYYY(r.listedDate) : "no listing saved") },
    { label: "Lease signed", render: (r) => formatMMDDYYYY(r.signedDate) },
    { label: "Days", render: (r) => r.days ?? "not counted" },
  ],
  managerDelinquency: [
    { label: "Recorded", render: (r) => formatMMDDYYYY(r.monthEnd) },
    { label: "Property", key: "address" },
    { label: "Unpaid", render: (r) => formatCurrency(r.amount) },
  ],
});

// Portfolio Associate records. Its task lists use coordinatorTasks.
Object.assign(BOOKKEEPING_EXPLAIN_COLUMNS, {
  associateShowings: [
    { label: "Property", key: "address" },
    { label: "Scheduled", render: (r) => new Date(r.scheduledFor).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) },
    { label: "Renters", key: "renters" },
    { label: "Outcome", key: "outcome" },
    { label: "Reason", key: "reason" },
    { label: "Counts", render: (r) => (r.excluded ? "not counted" : r.onTime ? "completed" : "against") },
  ],
  associateInquiries: [
    { label: "Name", key: "name" },
    { label: "Source", key: "source" },
    { label: "Wrote or called", render: (r) => formatShortMonthDayYear(r.contactedAt) },
    { label: "Replied", render: (r) => (r.repliedAt ? formatShortMonthDayYear(r.repliedAt) : "no reply") },
    { label: "Due", render: (r) => formatMMDDYYYY(r.replyBy) },
    { label: "On time", render: (r) => (r.onTime ? "yes" : "no") },
  ],
});

const SHEET_EXPLAIN_COLUMNS = {
  "New Doors Signed": [
    { label: "Owner", key: "owner" },
    { label: "Property", key: "address" },
    { label: "Signed", render: (r) => formatMMDDYYYY(r.signedDate) },
    { label: "Units", key: "units" },
    { label: "Doors credited", key: "doors" },
  ],
  "Comebacks": [
    { label: "Owner", key: "owner" },
    { label: "Property", key: "address" },
    { label: "Cancelled", render: (r) => formatMMDDYYYY(r.cancelledDate) },
    { label: "Reason", key: "reason" },
    { label: "Doors", key: "doors" },
  ],
  "Plan-to-Plus Conversions": [
    { label: "Owner", key: "owner" },
    { label: "Switched to Plus", render: (r) => formatMMDDYYYY(r.switchedDate) },
  ],
};

const KPI_EXPLAIN_COLUMNS = {
  "New Doors Signed": [
    { label: "Owner lead", key: "leadName" },
    { label: "Signed", render: (r) => formatMMDDYYYY(r.signedDate) },
    { label: "Units", key: "units" },
    { label: "Doors credited", key: "doors" },
  ],
  "Plan-to-Plus Conversions": [
    { label: "Owner", key: "owner" },
    { label: "Property", key: "properties" },
    { label: "First Plus fee", render: (r) => formatMMDDYYYY(r.firstPlusDate) },
  ],
  // CORRECTED 2026-07-19, per Jason directly, against a real vendor
  // screenshot: Property/Unit/Occupied (yes/no), not a bare unit ID with
  // an Occupied/Vacant label.
  "Portfolio Occupancy Rate": [
    { label: "Property", render: (r) => r.propertyAddress ?? "—" },
    { label: "Unit", render: (r) => r.unitNumber ?? "—" },
    { label: "Occupied", render: (r) => (r.occupied ? "yes" : "no") },
  ],
  "Delinquency Rate": [
    { label: "Property", render: (r) => r.propertyAddress ?? "—" },
    { label: "Unit", render: (r) => r.unitNumber ?? "—" },
    { label: "Balance", render: (r) => formatCurrencyPrecise(r.balance) },
  ],
  "Reconciliation Accuracy": [
    { label: "Bank Account", key: "accountName" },
    { label: "Last Reconciled", render: (r) => (r.lastReconciledDate ? formatMMDDYYYY(r.lastReconciledDate) : "never") },
    { label: "Months Done", render: (r) => `${r.monthsDone} / ${r.monthsExpected}` },
    { label: "Balance", render: (r) => formatCurrency(r.balance) },
    // "on track"/"Not Reconciled" -- per Jason directly 2026-07-26: "on
    // track" confirmed against a real vendor screenshot; "Not Reconciled"
    // (red) is our own wording for the not-on-track case, since the
    // vendor's real wording for that state hasn't been seen yet.
    // html: true — this render function intentionally returns a real
    // <span> for styling (see modal.js's cellHtml), unlike every other
    // column, which is why it opts out of the default HTML-escaping.
    { label: "Status", html: true, render: (r) => (r.onTrack ? "on track" : `<span class="recon-not-reconciled">Not Reconciled</span>`) },
  ],
  "Rent Processing Accuracy": [
    { label: "Property", render: (r) => r.propertyAddress ?? "—" },
    { label: "Unit", render: (r) => r.unitNumber ?? "—" },
    { label: "Reversed Date", render: (r) => formatMMDDYYYY(r.date) },
    { label: "Amount", render: (r) => formatCurrency(r.amount) },
    { label: "Category", key: "category" },
  ],
  "Vendor Compliance": [
    { label: "Vendor", key: "vendorName" },
    { label: "Category", render: (r) => r.category ?? "—" },
    { label: "Tax Payer ID", render: (r) => (r.hasTaxPayerId ? "yes" : "no") },
    { label: "Insurance Expires", render: (r) => formatMMDDYYYY(r.insuranceExpirationDate) },
    { label: "Status", render: (r) => vendorComplianceReason(r) },
  ],
  // CONFIRMED against a real vendor screenshot (2026-07-26): the vendor's
  // own site originally showed "TaxPayerId" (one word) here, a real
  // inconsistency with "Tax ID Type" (spaced) in the SAME table. Per Jason
  // directly (2026-07-27), the label is now spaced out to "Tax Payer ID"
  // here too, matching Vendor Compliance's column -- a deliberate departure
  // from the vendor's literal wording, not an oversight.
  "1099 Compliance": [
    { label: "Vendor", key: "vendorName" },
    { label: "Category", render: (r) => r.category ?? "—" },
    { label: "Tax ID Type", render: (r) => r.taxPayerIdType ?? "—" },
    { label: "Tax Payer ID", render: (r) => (r.hasTaxPayerId ? "yes" : "no") },
    { label: "Status", render: (r) => (r.compliant ? "Compliant" : "missing Tax Payer ID") },
  ],
  "Days on Market": [
    { label: "Address", render: (r) => r.address ?? "—" },
    { label: "Status", render: (r) => r.status ?? "—" },
    { label: "Health", key: "health" },
    { label: "Days", render: (r) => (r.daysOnMarket === null ? "—" : r.daysOnMarket) },
  ],
  "Application Processing Time": [
    { label: "Application", key: "applicationName" },
    { label: "Created", render: (r) => formatShortMonthDayYear(r.createdAt) },
    { label: "Closed", render: (r) => formatShortMonthDayYear(r.closedAt) },
    { label: "Hours", key: "hours" },
    { label: "Within 48h", render: (r) => (r.hours <= 48 ? "yes" : "no") },
  ],
  "Applicant Response Timeliness": [
    { label: "Application", key: "applicationName" },
    { label: "First Task", render: (r) => r.firstTaskDescription ?? "No completed task yet" },
    { label: "Hours to Complete", render: (r) => (r.hoursToComplete === null ? "—" : r.hoursToComplete) },
    { label: "Within 24h", render: (r) => (r.within24h === null ? "—" : r.within24h ? "yes" : "no") },
    { label: "Assignee", render: (r) => r.assignee ?? "—" },
  ],
  "Showing Completion Rate": [
    { label: "Unit", key: "unitId" },
    { label: "Showings Scheduled", key: "showingsScheduled" },
    { label: "Showings Completed", key: "showingsCompleted" },
  ],
  // CORRECTED 2026-07-19, per Jason directly, against a real vendor
  // screenshot: added the missing Status column (Stage and Status are
  // genuinely different fields — e.g. Stage "Send Lease" has Status
  // "working"), and switched Created/Closed to the vendor's real "Jun 28,
  // 2026" date format instead of a raw ISO slice.
  "Lease Renewal Rate": [
    { label: "Process", key: "processName" },
    { label: "Stage", render: (r) => r.stage ?? "—" },
    { label: "Status", render: (r) => r.status ?? "—" },
    { label: "Created", render: (r) => formatShortMonthDayYear(r.createdAt) },
    { label: "Closed", render: (r) => (r.closedAt ? formatShortMonthDayYear(r.closedAt) : "open") },
    { label: "Renewed", render: (r) => (r.renewed ? "yes" : "no") },
  ],
  "Property Readiness": [
    { label: "Task", render: (r) => r.taskDescription ?? "—" },
    { label: "Process", render: (r) => r.processName ?? "—" },
    { label: "Due", render: (r) => formatShortMonthDayYear(r.dueAt) },
    { label: "Completed", render: (r) => (r.completedAt ? formatShortMonthDayYear(r.completedAt) : "open") },
    { label: "On Time", render: (r) => (r.onTime ? "yes" : "no") },
    { label: "Assignee", render: (r) => r.assignee ?? "—" },
  ],
  // CONFIRMED against a real vendor screenshot (2026-07-27): TASK | PROCESS
  // | STAGE | DUE | COMPLETED | ON TIME | ASSIGNEE.
  "Renewal Follow-Up Timeliness": [
    { label: "Task", render: (r) => r.taskDescription ?? "—" },
    { label: "Process", render: (r) => r.processName ?? "—" },
    { label: "Stage", render: (r) => r.stage ?? "—" },
    { label: "Due", render: (r) => (r.dueAt ? formatShortMonthDayYear(r.dueAt) : "—") },
    { label: "Completed", render: (r) => formatShortMonthDayYear(r.completedAt) },
    { label: "On Time", render: (r) => (r.onTime ? "yes" : "no") },
    { label: "Assignee", render: (r) => r.assignee ?? "—" },
  ],
  // CONFIRMED against a real vendor screenshot (2026-07-27): TASK | PROCESS
  // | DUE | COMPLETED | ON TIME -- no Assignee column, since this KPI is
  // already scoped to one person by definition. `processName` is already
  // "standalone" (not null) for a process-less task, matching the vendor's
  // own real wording -- no `?? "—"` fallback needed here.
  "Task Completion Rate": [
    { label: "Task", render: (r) => r.taskDescription ?? "(no description)" },
    { label: "Process", key: "processName" },
    { label: "Due", render: (r) => (r.dueAt ? formatShortMonthDayYear(r.dueAt) : "—") },
    { label: "Completed", render: (r) => formatShortMonthDayYear(r.completedAt) },
    { label: "On Time", render: (r) => (r.onTime ? "yes" : "no") },
  ],
  // CONFIRMED against a real vendor screenshot (2026-07-27): PROCESS | TYPE
  // | TASKS | SKIPPED | LATE | INCOMPLETE | COMPLIANT.
  "Workflow Compliance": [
    { label: "Process", key: "processName" },
    { label: "Type", key: "processTypeLabel" },
    { label: "Tasks", key: "taskCount" },
    { label: "Skipped", key: "skippedCount" },
    { label: "Late", key: "lateCount" },
    { label: "Incomplete", key: "incompleteCount" },
    { label: "Compliant", render: (r) => (r.compliant ? "yes" : "no") },
  ],
  "Resident Response Time": [
    { label: "Task", render: (r) => r.taskDescription ?? "—" },
    { label: "Kind", key: "kind" },
    { label: "Start", render: (r) => formatShortMonthDayYear(r.startAt) },
    { label: "Completed", render: (r) => (r.completedAt ? formatShortMonthDayYear(r.completedAt) : "open") },
    { label: "Hours", render: (r) => (r.hours === null ? "—" : r.hours) },
    { label: "Within 24h", render: (r) => (r.within24BusinessHours === null ? "—" : r.within24BusinessHours ? "yes" : "no") },
  ],
  // CONFIRMED against a real vendor screenshot (2026-07-27): TASK | KIND |
  // START | COMPLETED | HOURS | WITHIN 24H -- identical shape to Resident
  // Response Time above (Start here is really due_at, per that KPI's own
  // formula difference, but the vendor's own column header still just says
  // "Start" -- matched literally).
  "Leasing Response Time": [
    { label: "Task", render: (r) => r.taskDescription ?? "—" },
    { label: "Kind", key: "kind" },
    { label: "Start", render: (r) => formatShortMonthDayYear(r.startAt) },
    { label: "Completed", render: (r) => formatShortMonthDayYear(r.completedAt) },
    { label: "Hours", key: "hours" },
    { label: "Within 24h", render: (r) => (r.within24BusinessHours ? "yes" : "no") },
  ],
};

// KPI name is clickable (has a "›" chevron) — matches the vendor site's own
// "tap any KPI to see the data behind it" pattern. For KPIs with a real,
// live-verified formula, this fetches the actual formula text and the real
// records that produced the number; for anything not wired up yet, it
// shows an honest "not available yet" message rather than fabricating one.
// ADDED 2026-07-19, per Jason directly, against a real vendor screenshot:
// the vendor's own KPI explain modal has a subtitle line above the note
// box ("212 / 230 = 92.2% · target ≥95%") that we were missing entirely.
// The fraction shown is specific to each KPI's own real-world unit (units
// for Occupancy, dollars for Delinquency, processes for Renewal Rate,
// etc.) so this is a per-KPI builder, not one generic formula — starting
// with Occupancy Rate (the only one confirmed against a screenshot so
// far) and extended as more vendor screenshots come in.
const KPI_SUBTITLE_BUILDERS = {
  "Portfolio Occupancy Rate": (result, kpi) => {
    const occupied = result.rows.filter((r) => r.occupied).length;
    const total = result.rows.length;
    return `${occupied} / ${total} = ${formatKpiActual(kpi)} · target ${formatKpiTarget(kpi)}`;
  },
  // Note the vendor's OWN subtitle for this specific KPI uses literal "--"
  // and ">=" (not the "·"/"≥" the Occupancy Rate subtitle uses) — a real,
  // confirmed inconsistency in the vendor's own site between KPIs, matched
  // exactly as observed rather than forced into one universal format.
  "Lease Renewal Rate": (result, kpi) => {
    const renewed = result.rows.filter((r) => r.renewed).length;
    const stillInProgress = result.rows.filter((r) => r.status === "working").length;
    const decided = result.rows.length - stillInProgress;
    return `${formatKpiActual(kpi)} renewed (${renewed}/${decided} decided; ${stillInProgress} still in progress) -- target >=${formatKpiValue(kpi.targetValue, kpi.unit)}`;
  },
  // CONFIRMED against a real vendor screenshot (2026-07-19): cents-level
  // precision, "÷" (not "/"), and "delinquent"/"rent roll" labels. The
  // rows behind this KPI only include the delinquent leases, not every
  // active lease, so the total-rent denominator is backed out from the
  // already-computed percent rather than summed directly.
  "Delinquency Rate": (result, kpi) => {
    const delinquentTotal = result.rows.reduce((sum, r) => sum + r.balance, 0);
    const rentTotal = delinquentTotal / (kpi.actualValue / 100);
    return `${formatCurrencyPrecise(delinquentTotal)} delinquent ÷ ${formatCurrencyPrecise(rentTotal)} rent roll = ${formatKpiActual(kpi)} · target ${formatKpiTarget(kpi)}`;
  },
  // CONFIRMED against a real vendor screenshot (2026-07-19): "Avg 29 ·
  // Median 10", no target shown at all. avg/median come straight from the
  // API response (the same vendor-confirmed Healthy-only calculation the
  // tile itself uses) rather than being re-derived from the drill-down
  // rows, which now intentionally include every tracked unit regardless
  // of health.
  "Days on Market": (result) => {
    const avg = result.avgDaysOnMarket === null ? "—" : `${Math.round(result.avgDaysOnMarket)}d`;
    const median = result.medianDaysOnMarket === null ? "—" : `${Math.round(result.medianDaysOnMarket)}d`;
    return `Avg ${avg} · Median ${median}`;
  },
  // CONFIRMED against a real vendor screenshot (2026-07-26) for the
  // zero-data case only: "No completed months in this period yet". The
  // has-data phrasing below is NOT yet confirmed against a screenshot --
  // built in the same "X/Y -- target Z%" style used elsewhere as a
  // reasonable default, to be corrected if a real screenshot ever shows
  // otherwise.
  "Reconciliation Accuracy": (result, kpi) => {
    const scored = result.rows.filter((r) => !r.excluded);
    const done = scored.reduce((sum, r) => sum + r.monthsDone, 0);
    const expected = scored.reduce((sum, r) => sum + r.monthsExpected, 0);
    if (expected === 0) return "No completed months in this period yet";
    return `${done}/${expected} months completed -- target ${formatKpiValue(kpi.targetValue, kpi.unit)}`;
  },
  // CONFIRMED against a real vendor screenshot (2026-07-26): "0 operational
  // reversals ÷ 203 payments within This month · Jul 1 – Jul 26, 2026 =
  // 100% clean · 4 NSF/bounced excluded · target 100%" -- window text uses
  // OUR real quarter-to-date window (same "describe our actual window"
  // rule as Reconciliation Accuracy above), not the vendor's literal
  // "This month" wording.
  "Rent Processing Accuracy": (result, kpi) => {
    const windowLabel = `${formatQuarterLabel(tpActiveQuarter)} · ${formatDateRange({ from: result.from, to: result.to })}`;
    // "100% clean", not "100.0%" -- confirmed against a real vendor
    // screenshot: whole-number accuracy drops the decimal here (unlike
    // e.g. Property Readiness's confirmed "76.1%", which keeps it).
    const accuracyText = Number.isInteger(kpi.actualValue) ? `${kpi.actualValue}%` : formatKpiActual(kpi);
    return `${result.operationalReversalCount} operational reversals ÷ ${result.paymentCount} payments within ${windowLabel} = ${accuracyText} clean · ${result.nsfReversalCount} NSF/bounced excluded · target ${formatKpiValue(kpi.targetValue, kpi.unit)}`;
  },
  // CONFIRMED against a real vendor screenshot (2026-07-20): "76.1% on
  // time (51/67) -- target 100%" -- note the target has NO ">="/"≥"
  // symbol here, a third distinct subtitle style alongside Occupancy's
  // "·"/"≥" and Renewal Rate's "--"/">=".
  "Property Readiness": (result, kpi) => {
    const onTime = result.rows.filter((r) => r.onTime).length;
    const total = result.rows.length;
    return `${formatKpiActual(kpi)} on time (${onTime}/${total}) -- target ${formatKpiValue(kpi.targetValue, kpi.unit)}`;
  },
  // CONFIRMED against a real vendor screenshot (2026-07-20): "Avg 5.5
  // hours -- 8/8 within 24 biz hours -- target <=24h" -- written out
  // manually (not via formatKpiActual/formatKpiValue) since the vendor
  // shows one decimal place and the word "hours", not the rounded "5h"
  // style used elsewhere for this unit.
  "Resident Response Time": (result, kpi) => {
    const within = result.rows.filter((r) => r.within24BusinessHours).length;
    const total = result.rows.length;
    return `Avg ${kpi.actualValue} hours -- ${within}/${total} within 24 biz hours -- target <=${Math.round(kpi.targetValue)}h`;
  },
  // CONFIRMED against a real vendor screenshot (2026-07-26): "32 compliant
  // ÷ 58 maintenance/trade vendors (Category starts with "Contractor") =
  // 55.2% · target 100%". The real compliant/scoped counts now come from
  // the drill-down rows themselves (post exclude-from-1099 filter, per
  // Jason 2026-07-26), so this stays correct even though it changes the
  // vendor's own screenshot numbers slightly going forward.
  "Vendor Compliance": (result, kpi) => {
    const compliant = result.rows.filter((r) => r.compliant).length;
    const scoped = result.rows.length;
    return `${compliant} compliant ÷ ${scoped} maintenance/trade vendors (Category starts with "Contractor") = ${formatKpiActual(kpi)} · target ${formatKpiValue(kpi.targetValue, kpi.unit)}`;
  },
  // CONFIRMED against a real vendor screenshot (2026-07-26): "46 with
  // TaxPayerId ÷ 58 flagged IncludeIn1099 = 79.3% · target 100% by Jan" --
  // "target 100% by Jan" is the vendor's real DEADLINE-based target, not
  // our own scoring engine's plain ≥100% threshold (a known, documented
  // simplification, see docs/vendor-reference.md) -- written out literally
  // here rather than derived from kpi.targetValue/targetOperator, since our
  // scoring model can't represent "by Jan" at all. "Tax Payer ID" (spaced)
  // per Jason directly (2026-07-27), departing from the vendor's literal
  // one-word wording -- same treatment as the column label above.
  "1099 Compliance": (result, kpi) => {
    const compliant = result.rows.filter((r) => r.compliant).length;
    const requiring = result.rows.length;
    return `${compliant} with Tax Payer ID ÷ ${requiring} flagged IncludeIn1099 = ${formatKpiActual(kpi)} · target 100% by Jan`;
  },
  // CONFIRMED against a real vendor screenshot (2026-07-26): "60% within
  // 24h (18/30) -- target >= 95%" -- ">=" WITH a space here, unlike Lease
  // Renewal Rate's ">=" with no space -- a real, confirmed inconsistency in
  // the vendor's own site, matched exactly as observed.
  "Applicant Response Timeliness": (result, kpi) => {
    const within = result.rows.filter((r) => r.within24h).length;
    const total = result.rows.length;
    const accuracyText = Number.isInteger(kpi.actualValue) ? `${kpi.actualValue}%` : formatKpiActual(kpi);
    return `${accuracyText} within 24h (${within}/${total}) -- target >= ${formatKpiValue(kpi.targetValue, kpi.unit)}`;
  },
  // CONFIRMED against a real vendor screenshot (2026-07-26): "Avg 245.8
  // hours -- 0/6 within 48h -- target <= 48h".
  "Application Processing Time": (result, kpi) => {
    const within = result.rows.filter((r) => r.hours <= 48).length;
    const total = result.rows.length;
    return `Avg ${kpi.actualValue} hours -- ${within}/${total} within 48h -- target <= ${Math.round(kpi.targetValue)}h`;
  },
  // CONFIRMED against a real vendor screenshot (2026-07-27): "92.1% on time
  // (480/521) -- target >= 95%". Our own population is a disclosed
  // approximation (see the note builder below), so the counts will read
  // real numbers close to, but not pixel-identical to, that screenshot.
  "Task Completion Rate": (result, kpi) => {
    const onTime = result.rows.filter((r) => r.onTime).length;
    const total = result.rows.length;
    const accuracyText = Number.isInteger(kpi.actualValue) ? `${kpi.actualValue}%` : formatKpiActual(kpi);
    return `${accuracyText} on time (${onTime}/${total}) -- target >= ${formatKpiValue(kpi.targetValue, kpi.unit)}`;
  },
  // Vendor's real screenshot (2026-07-27) showed "81.1% on time (133/164)
  // -- target >= 95%" -- same "target >= X%" (spaced) style confirmed for
  // Applicant Response Timeliness. Our own on-time rule is a disclosed
  // approximation (see the note builder below), so this will read a real
  // number close to, but not pixel-identical to, that screenshot.
  "Renewal Follow-Up Timeliness": (result, kpi) => {
    const onTime = result.rows.filter((r) => r.onTime).length;
    const total = result.rows.length;
    const accuracyText = Number.isInteger(kpi.actualValue) ? `${kpi.actualValue}%` : formatKpiActual(kpi);
    return `${accuracyText} on time (${onTime}/${total}) -- target >= ${formatKpiValue(kpi.targetValue, kpi.unit)}`;
  },
  // CONFIRMED against a real vendor screenshot (2026-07-27): "36.4%
  // compliant (12/33) -- target 100%" -- note the vendor's own wording has
  // no ">=" here, unlike every percent KPI above; matched exactly as
  // observed. Our own process-type scope is a disclosed approximation (see
  // the note builder below), so the counts will read real numbers close
  // to, but not pixel-identical to, that screenshot.
  "Workflow Compliance": (result, kpi) => {
    const compliant = result.rows.filter((r) => r.compliant).length;
    const total = result.rows.length;
    const accuracyText = Number.isInteger(kpi.actualValue) ? `${kpi.actualValue}%` : formatKpiActual(kpi);
    return `${accuracyText} compliant (${compliant}/${total}) -- target ${formatKpiValue(kpi.targetValue, kpi.unit)}`;
  },
  // CONFIRMED against a real vendor screenshot (2026-07-27): "Avg 8.1 hours
  // -- 122/133 within 24 biz hours -- target <= 24h" -- note the space
  // after "<=" here, unlike Resident Response Time's own "target <=24h"
  // (no space) -- a real, confirmed inconsistency in the vendor's own
  // site, matched exactly as observed.
  "Leasing Response Time": (result, kpi) => {
    const within = result.rows.filter((r) => r.within24BusinessHours).length;
    const total = result.rows.length;
    return `Avg ${kpi.actualValue} hours -- ${within}/${total} within 24 biz hours -- target <= ${Math.round(kpi.targetValue)}h`;
  },
};

// Most KPIs' modal title is just the bare KPI name — a few have their own
// real vendor wording confirmed against a screenshot. A value can be a
// plain string or, for titles that embed the actual date range queried
// (Property Readiness, Resident Response Time), a function of the API
// result.
const KPI_TITLE_OVERRIDES = {
  "Lease Renewal Rate": "Lease Renewal Rate -- LS Process View (12 mo)",
  "Days on Market": "Days on market",
  "Property Readiness": (result) => `Property Readiness -- Move In Tasks (${result.from} – ${result.to})`,
  "Resident Response Time": (result) => `Resident Response Time -- Asst. Property Manager (${result.from} – ${result.to})`,
  // CONFIRMED against a real vendor screenshot (2026-07-26): "Applicant
  // Response Timeliness (2026-07-01 – 2026-07-26)" -- an explicit date
  // range, replacing the stale "(90d)" assumption this used to be built on.
  "Applicant Response Timeliness": (result) => `Applicant Response Timeliness (${result.from} – ${result.to})`,
  // CONFIRMED against a real vendor screenshot (2026-07-26): "Application
  // Processing Time (2026-07-01 – 2026-07-26)".
  "Application Processing Time": (result) => `Application Processing Time (${result.from} – ${result.to})`,
  // CONFIRMED against a real vendor screenshot (2026-07-27): "Renewal
  // Follow-Up Timeliness (2026-07-01 – 2026-07-27)".
  "Renewal Follow-Up Timeliness": (result) => `Renewal Follow-Up Timeliness (${result.from} – ${result.to})`,
  // CONFIRMED against a real vendor screenshot (2026-07-27): "Task
  // Completion Rate -- Administrative Assistant (2026-07-01 – 2026-07-27)".
  "Task Completion Rate": (result) => `Task Completion Rate -- Administrative Assistant (${result.from} – ${result.to})`,
  // CONFIRMED against a real vendor screenshot (2026-07-27): "Workflow
  // Compliance -- Administrative Assistant (2026-07-01 – 2026-07-27)".
  "Workflow Compliance": (result) => `Workflow Compliance -- Administrative Assistant (${result.from} – ${result.to})`,
  // CONFIRMED against a real vendor screenshot (2026-07-27): the vendor's
  // own drilldown modal for this KPI is literally titled "Resident
  // Response Time -- Admin Assistant" -- NOT "Leasing Response Time," and
  // "Admin" not "Administrative" -- reusing the exact title style of the
  // unrelated Portfolio Assistant KPI of that name. Matched exactly as
  // observed rather than "corrected" to the summary tile's own name.
  "Leasing Response Time": (result) => `Resident Response Time -- Admin Assistant (${result.from} – ${result.to})`,
};

function resolveKpiTitle(kpiName, result) {
  const override = KPI_TITLE_OVERRIDES[kpiName];
  if (typeof override === "function") return override(result);
  return override ?? kpiName;
}

// Most KPIs' modal Note box is just the static formula text from
// KPI_EXPLAIN_FORMULAS. Reconciliation Accuracy's real vendor note is
// dynamic, embedding live-computed numbers -- matched in the vendor's
// own style (2026-07-26 screenshot: "count how many of the 0 completed
// month(s) inside This month · Jul 1 – Jul 26, 2026 have a finished
// reconciliation... 0 excluded... Source: bank_accounts/reconciliations
// tables..."), but describing OUR real scoring window -- per Jason
// directly, "describe our actual window" -- since our window is the
// quarter-to-date, not literally "This month" (those just happen to look
// identical in July; they'd diverge once August starts).
const KPI_NOTE_BUILDERS = {
  "Reconciliation Accuracy": (result) => {
    const expectedMonths = result.rows[0]?.monthsExpected ?? 0;
    const externallyLinkedCount = result.rows.filter((r) => r.externallyLinked).length;
    const zeroBalanceExcludedCount = result.rows.filter((r) => r.excluded && !r.externallyLinked).length;
    const windowLabel = `${formatQuarterLabel(tpActiveQuarter)} · ${formatDateRange({ from: result.from, to: result.to })}`;
    return `Formula: Across active bank accounts, count how many of the ${expectedMonths} completed month(s) inside ${windowLabel} have a finished reconciliation (StatementEndingDate falls in that month, IsFinished=true). Accuracy = done ÷ expected. A partial current month is not yet reconcilable and is not counted. Accounts with ZERO finished reconciliations AND a $0 balance are excluded entirely (nothing to reconcile) — ${zeroBalanceExcludedCount} excluded. Externally-linked (bank-feed) accounts are also excluded entirely, since Buildium's API can't confirm their reconciliation status even though they may genuinely be reconciled — ${externallyLinkedCount} excluded. Source: bank_accounts/reconciliations tables, synced nightly from Buildium /v1/bankaccounts and /v1/bankaccounts/{id}/reconciliations.`;
  },
  // CONFIRMED against a real vendor screenshot (2026-07-26), same "describe
  // our actual window" treatment as Reconciliation Accuracy above.
  "Rent Processing Accuracy": (result) => {
    const windowLabel = `${formatQuarterLabel(tpActiveQuarter)} · ${formatDateRange({ from: result.from, to: result.to })}`;
    const totalReversals = result.operationalReversalCount + result.nsfReversalCount;
    return `Formula: 1 − (operational ReversePayment count ÷ Payment count) across every active lease, within ${windowLabel}. NSF / bounced / charged-back / returned reversals are tenant-driven (not a processing error) and are EXCLUDED from the accuracy %, but still listed here as informational. A reversal is classified NSF if its memo matches NSF/returned/bounced/insufficient/chargeback/declined OR it is within 5 days of an NSF fee on the same lease. Of ${totalReversals} total reversals: ${result.operationalReversalCount} operational (counted), ${result.nsfReversalCount} NSF (excluded). Source: Buildium /v1/leases/{leaseId}/transactions, TransactionTypeEnum = Payment / ReversePayment. ${result.activeLeaseCount} active leases checked.`;
  },
  // Scope/formula wording CONFIRMED against a real vendor screenshot
  // (2026-07-26). The exclude-from-1099 sentence is OUR OWN addition, not
  // in that screenshot -- per Jason directly (2026-07-26), a vendor with
  // Buildium's "Exclude from 1099" box checked (1099-NEC tax filing section
  // on the vendor's own Summary tab) doesn't need a tax ID or insurance at
  // all, so it's now scoped out of this KPI entirely, same as the
  // maintenance-category and active-status scoping already documented here.
  "Vendor Compliance": () => {
    return `Scope: maintenance/trade vendors (Category starts with "Contractor"). Buildium's ?statuses=Active filter is unreliable so vendors are re-filtered on each record's own IsActive flag (inactive vendors dropped). Maintenance/trade vendors are identified by the built-in vendor Category field (names starting with "Contractor", e.g. Contractors - Plumbing/HVAC/Electrical/Roofing); non-service expense categories (Restaurants, Gas Stations, Suppliers, Travel, etc.) are excluded. If no maintenance categories are found, the metric falls back to all active vendors. Vendors with "Exclude from 1099" checked in Buildium (TaxInformation.IncludeIn1099 = false) are excluded entirely -- they don't require a tax ID or insurance on file. Formula: scoped vendors where Tax Payer ID is populated AND (VendorInsurance.ExpirationDate > today OR the vendor's Category is "Contractor - RE Contractor (1099 Work)", which doesn't require insurance for this kind of one-off referral work), ÷ total scoped vendors. Source: Buildium /v1/vendors, reading IsActive, Category.Name, TaxInformation.TaxPayerId, TaxInformation.IncludeIn1099 and VendorInsurance.ExpirationDate.`;
  },
  // Scope/formula wording CONFIRMED against a real vendor screenshot
  // (2026-07-26); "Tax Payer ID" (spaced) per Jason directly (2026-07-27).
  "1099 Compliance": () => {
    return `Scope: maintenance/trade vendors (Category starts with "Contractor"). Formula: scoped vendors where IncludeIn1099 is true AND Tax Payer ID is populated, ÷ scoped vendors where IncludeIn1099 is true. Source: Buildium /v1/vendors (IsActive + Category.Name), reading TaxInformation.IncludeIn1099 and TaxInformation.TaxPayerId.`;
  },
  // CONFIRMED against a real vendor screenshot (2026-07-26).
  "Applicant Response Timeliness": () => {
    return `First completed task per Applications Process. No Leasing Specialist assigned -- showing all assignees.`;
  },
  // CONFIRMED against a real vendor screenshot (2026-07-26).
  "Application Processing Time": () => {
    return `Applications Process: created_at to closed_at. No Leasing Specialist assigned.`;
  },
  // ADDED 2026-07-27, per Jason directly. This KPI previously showed "No
  // data" -- built now against a real vendor drill-down screenshot, but the
  // exact "on time" tolerance the vendor's own site uses is NOT confirmed
  // (Jason: "Honestly, I don't know"). Disclosed here plainly rather than
  // silently guessed, same treatment as Resident Response Time/Property
  // Readiness's own known discrepancies elsewhere on this dashboard.
  "Renewal Follow-Up Timeliness": () => {
    return `Scope: real "todo" tasks (not automated emails) on the 07 Lease Renewal Process, completed this period -- population is scoped by when the TASK was completed, not when it was due (a different rule than Property Readiness). Formula: on time = completed on or before the due date's calendar day. Note: the exact tolerance the vendor's own site uses for "on time" isn't confirmed -- comparing to the precise minute produced a nonsensical result (many tasks' due times reset close to their own completion), so this uses same-calendar-day as the closest defensible rule found. Expect a real, modest gap from the vendor's own number, not a live-data-drift issue. No Leasing Specialist assigned -- showing all assignees. Source: LeadSimple tasks, kind = todo, process_type = 07 Lease Renewal Process.`;
  },
  // ADDED 2026-07-27, per Jason directly. The "on time" RULE below is
  // vendor-CONFIRMED word-for-word from their own note text -- unlike
  // every other approximate KPI on this dashboard, this one isn't a guess.
  // The POPULATION (which of Belinda's tasks count) is the part that's a
  // disclosed approximation.
  "Task Completion Rate": () => {
    return `Scope: tasks assigned to Belinda (assistant@limehousepm.com), completed this period, kind = "todo" or "process" (real interactive tasks and process-milestone entries; automated emails and stage-transition markers are excluded). Formula (vendor-confirmed exactly): on time = completed on or before the due date's calendar day, Eastern Time. Note: the exact set of task kinds the vendor's own site counts isn't confirmed -- "todo" alone undercounts real examples from their own screenshot (some had no description and were "process"-kind, not "todo"), so this uses todo + process as the closest defensible rule found; expect a real, modest population gap from the vendor's own number, not a live-data-drift issue. Source: LeadSimple tasks, assignee.email = assistant@limehousepm.com.`;
  },
  // ADDED 2026-07-27, per Jason directly. The COMPLIANCE RULE below is
  // vendor-CONFIRMED exactly from their own note text and verified against
  // all 9 visible rows on the real screenshot. The PROCESS-TYPE SCOPE
  // (which of Belinda's processes count) is the part that's a disclosed
  // approximation.
  "Workflow Compliance": () => {
    return `Scope: 05 Applications / 06 Move In / 04 Marketing Processes created this period with at least one task assigned to Belinda (assistant@limehousepm.com). Formula (vendor-confirmed exactly): compliant = none of her tasks on the process were skipped and none were completed late (completed after the due date's calendar day, Eastern Time) -- a task that's simply not finished yet doesn't count against her on its own. Note: the vendor's own note text doesn't name which process types count; the real screenshot only ever shows these three (the same three this dashboard already tracks Belinda's real tasks on), so this scopes to exactly those -- if she picks up tasks on a 4th process type (e.g. 07 Lease Renewal), this would undercount until that's confirmed and added. Source: LeadSimple processes and tasks, assignee.email = assistant@limehousepm.com.`;
  },
};

function buildKpiNote(kpiName, result) {
  const builder = KPI_NOTE_BUILDERS[kpiName];
  if (builder) return builder(result);
  return `Formula: ${result.formula}`;
}

// Most subtitle builders assume a real actualValue and would show a
// meaningless "—"-filled string for a "No data" KPI, so buildKpiSubtitle
// skips them by default. Reconciliation Accuracy is the one confirmed
// exception (2026-07-26, real vendor screenshot): the vendor shows a
// subtitle ("No completed months in this period yet") even with zero
// data, and its builder already handles that case explicitly.
const SUBTITLE_BUILDERS_ALLOWED_WITHOUT_DATA = new Set(["Reconciliation Accuracy"]);

function buildKpiSubtitle(kpiName, result) {
  const builder = KPI_SUBTITLE_BUILDERS[kpiName];
  if (!builder) return undefined;
  const role = tpRolesData.roles.find((r) => r.roleDisplayName === tpActiveRole);
  const kpi = role?.kpis.find((k) => k.kpiName === kpiName);
  if (!kpi) return undefined;
  if (!kpi.hasData && !SUBTITLE_BUILDERS_ALLOWED_WITHOUT_DATA.has(kpiName)) return undefined;
  return builder(result, kpi);
}

function wireKpiNameClicks() {
  document.querySelectorAll(".kpi-name-link").forEach((el) => {
    el.addEventListener("click", async (e) => {
      e.stopPropagation();
      const kpiName = el.dataset.kpiName;
      openLoadingModal(kpiName);
      try {
        const result = await apiGet(
          `/api/team-performance/kpi-explain/${encodeURIComponent(kpiName)}?quarter=${tpActiveQuarter}&role=${encodeURIComponent(
            tpRolesData.roles.find((r) => r.roleDisplayName === tpActiveRole)?.role ?? ""
          )}`
        );
        const columns =
          BOOKKEEPING_EXPLAIN_COLUMNS[result.columns ?? kpiName] ??
          (result.source === "spreadsheet" ? SHEET_EXPLAIN_COLUMNS : KPI_EXPLAIN_COLUMNS)[kpiName] ??
          [];
        openDrillDownModal({
          title: result.columns ? kpiName : resolveKpiTitle(kpiName, result),
          // The older subtitle and note describe the monthly method.
          subtitle: result.columns ? undefined : buildKpiSubtitle(kpiName, result),
          note: result.columns ? result.formula : buildKpiNote(kpiName, result),
          columns,
          rows: result.rows,
          emptyText: "No records behind this KPI for the selected period.",
        });
        if (result.excuses) addExcusePanel(result);
      } catch (err) {
        openDrillDownModal({
          title: kpiName,
          columns: [],
          rows: [],
          emptyText:
            err.status === 404
              ? "The data behind this KPI isn't wired up yet — only the score band and payout are live right now."
              : `Couldn't load the data behind this KPI: ${err.message}`,
        });
      }
    });
  });
}

// Excused payout dates, shown above the Owner Disbursement records, with the
// Excuse button for people allowed to override.
// The how-to, shown on hover (or tap) of the "?" beside the Excuse button.
const EXCUSE_HELP = `<span class="excuse-help" tabindex="0" aria-label="How the Excuse button works">?
  <span class="excuse-tip" role="tooltip">
    <strong>Excusing a late payout</strong><br>
    Use it when a payout was late for a reason we could not control, such as a payment processor outage.<br><br>
    Pick the date, type the reason, and click Excuse. The score recalculates.<br><br>
    It covers every late or reversed payout sent that day. On-time payouts are not affected.<br><br>
    To undo, click "remove", then click again.<br><br>
    If you typed your own number with Override, that number stays until you remove it.
  </span>
</span>`;

function addExcusePanel(result) {
  const body = document.querySelector("#drill-down-overlay .modal-body");
  if (!body) return;
  const excused = new Set(result.excuses.map((e) => e.date));
  const open = {};
  for (const r of result.rows) if (!r.onTime && !excused.has(r.date)) open[r.date] = (open[r.date] || 0) + 1;

  const list = result.excuses
    .map(
      (e) => `<p class="excuse-line">Excused ${formatMMDDYYYY(e.date)}: ${escapeHtml(e.reason)}${
        result.canExcuse ? ` <button type="button" class="excuse-remove" data-id="${Number(e.id)}">remove</button>` : ""
      }</p>`
    )
    .join("");
  const form =
    result.canExcuse && Object.keys(open).length
      ? `<form class="excuse-form">
          <select name="date" aria-label="Payout date">${Object.keys(open)
            .sort()
            .map((d) => `<option value="${escapeHtml(d)}">${formatMMDDYYYY(d)} (${open[d]} counted against)</option>`)
            .join("")}</select>
          <input name="reason" type="text" maxlength="500" required placeholder="Reason, such as payment processor outage" aria-label="Reason">
          <button type="submit" class="entry-save">Excuse</button>
          ${EXCUSE_HELP}
        </form>`
      : result.canExcuse
        ? `<p class="excuse-line">No late payouts left to excuse. ${EXCUSE_HELP}</p>`
        : "";
  if (!list && !form) return;

  const panel = document.createElement("div");
  panel.className = "excuse-panel";
  panel.innerHTML = `${list}${form}<p class="entry-error"></p>`;
  body.prepend(panel);
  const error = panel.querySelector(".entry-error");

  // Redraw the score, then reopen the records so the change is visible.
  const redraw = async (response) => {
    closeDrillDownModal();
    await loadAndRender();
    document.querySelector('.kpi-name-link[data-kpi-name="Owner Disbursement Timeliness"]')?.click();
    if (response.refreshed === false) alert("Saved, but the score didn't recalculate yet. It will on the next refresh.");
  };

  panel.querySelector(".excuse-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = event.target.querySelector("button");
    button.disabled = true;
    try {
      await redraw(
        await apiPost("/api/team-performance/payout-excuses", {
          date: event.target.elements.date.value,
          reason: event.target.elements.reason.value,
        })
      );
    } catch (err) {
      button.disabled = false;
      error.textContent = err.message;
    }
  });
  panel.querySelectorAll(".excuse-remove").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!button.dataset.confirming) {
        button.dataset.confirming = "yes";
        button.textContent = "click again to remove";
        return;
      }
      button.disabled = true;
      try {
        await redraw(await apiDelete(`/api/team-performance/payout-excuses/${button.dataset.id}`));
      } catch (err) {
        button.disabled = false;
        error.textContent = err.message;
      }
    });
  });
}

// "Better·2" — band name + raw point value (0-3), matching the vendor's
// own pill text exactly, per Jason directly. scorePoints is passed in
// separately (not read off a lookup table) since it's already the real
// value scoring.ts computed for this exact KPI.
function bandPill(band, hasData, scorePoints) {
  if (!hasData || !band) return `<span class="band-pill band-none">No data</span>`;
  const labels = { best: "Best", better: "Better", good: "Good", red: "Red" };
  return `<span class="band-pill band-${band}">${labels[band]}·${scorePoints}</span>`;
}
