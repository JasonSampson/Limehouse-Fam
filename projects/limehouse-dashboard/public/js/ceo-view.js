// Tab 3: CEO View. No separate password (uses the main session). Financials
// only: balances and income are fetched independently via Promise.allSettled so a failure in one doesn't
// blank the other:
// Gross Income / Net Income / Revenue Per Unit — charts + tiles, from
//    /api/ceo-view/income. The route exists and returns a well-formed
//    shape, but the underlying Buildium GL numbers are flagged `unverified:
//    true` by the API itself (no live Buildium credentials yet for this
//    project) — shown with a small note rather than hidden, since the
//    numbers ARE real once a live key exists and the shape won't change.

document.addEventListener("DOMContentLoaded", () => {
  renderHeader("ceo");
  loadCeoView();
  window.addEventListener("lh:sync-complete", loadCeoView);
});

// Kept at module scope so the RPU tile's click handler (wireCeoTileClicks)
// can read the same months data the tile itself was rendered from, instead
// of re-fetching /api/ceo-view/income a second time just to open a modal.
let currentIncomeData = null;

async function loadCeoView() {
  const content = document.getElementById("page-content");
  content.innerHTML = `<p class="loading-text">Loading CEO View…</p>`;

  const [incomeResult, balancesResult] = await Promise.allSettled([
    apiGet("/api/ceo-view/income"),
    apiGet("/api/ceo-view/account-balances"),
  ]);

  const incomeData = incomeResult.status === "fulfilled" ? incomeResult.value : null;
  const balancesData = balancesResult.status === "fulfilled" ? balancesResult.value : null;
  currentIncomeData = incomeData;

  content.innerHTML = `
    <p class="context-line">CEO VIEW · FINANCIAL PERFORMANCE</p>
    ${renderTopTileRow(balancesData, incomeData)}
    ${renderFinancialCharts(incomeData)}
  `;

  wireCeoTileClicks();
}

// Pure computation shared by the top tile row and the by-year charts below
// it — kept in one place so the YTD/last-month numbers can never drift
// between the two.
function computeFinancialTileValues(incomeData) {
  const months = (incomeData && incomeData.months) || [];
  const currentYear = new Date().getUTCFullYear();
  const ytdMonths = months.filter((m) => m.month.startsWith(String(currentYear)));
  const grossIncomeYtd = ytdMonths.reduce((sum, m) => sum + m.grossIncome, 0);
  const netIncomeYtd = ytdMonths.reduce((sum, m) => sum + m.netIncome, 0);
  // FIXED 2026-07-06: "RPU — Last Month" means the last FULLY COMPLETED
  // calendar month, same as every other "last month" tile in this app —
  // not months[months.length-1], which is always the current,
  // still-in-progress month.
  const currentMonthKey = new Date().toISOString().slice(0, 7); // "YYYY-MM"
  const completedMonths = months.filter((m) => m.month < currentMonthKey);
  const lastMonth = completedMonths.length > 0 ? completedMonths[completedMonths.length - 1] : null;

  // ADDED 2026-07-29, per Jason directly: the RPU drill-down and the
  // tile's own "Avg 12 mo" sub-line both need the trailing 12 COMPLETED
  // months (same "last fully elapsed month" anchor as lastMonth above, not
  // the current in-progress month) — last12Rpu is that slice, oldest
  // first, matching every other monthly list in this app.
  const last12Rpu = completedMonths.slice(-12);
  const rpuValues = last12Rpu.map((m) => m.revenuePerUnit).filter((v) => typeof v === "number");
  const avg12MoRpu = rpuValues.length > 0 ? rpuValues.reduce((sum, v) => sum + v, 0) / rpuValues.length : null;

  const coverageNote = incomeData && incomeData.coverage && !incomeData.coverage.fullyCovered
    ? incomeData.coverage.earliestEntryDate
      ? `Data only goes back to ${incomeData.coverage.earliestEntryDate} in Buildium — earlier months aren't available.`
      : "No financial history came back from Buildium for this range yet."
    : null;

  const unverifiedNote = incomeData && incomeData.unverified
    ? "These numbers come straight from Buildium's ledger but haven't been double-checked against a live account yet — treat as provisional until confirmed."
    : null;

  return { months, currentYear, grossIncomeYtd, netIncomeYtd, lastMonth, last12Rpu, avg12MoRpu, coverageNote, unverifiedNote };
}

// Top-row summary tiles — REORGANIZED 2026-07-26, per Jason directly:
// Account Balances (new), then Gross Income — YTD, Net Income — YTD, RPU —
// Last Month, left to right in that order. Previously each of the 3
// income metrics had its own tile stacked directly under its own chart;
// they're pulled up here into one shared row instead, and the charts below
// no longer render a tile of their own.
//
// UPDATED 2026-07-26, per Jason directly: Account Balances lists every
// account + balance directly in the tile (no click-through) — built by
// hand rather than via tileHtml() since it's a list, not one headline
// number. align-items:start on this row keeps it from stretching the 3
// simple number tiles beside it to match its taller height (CSS grid's
// default is to stretch every cell in a row to the tallest one).
function renderTopTileRow(balancesData, incomeData) {
  const { months, grossIncomeYtd, netIncomeYtd, lastMonth, avg12MoRpu } = computeFinancialTileValues(incomeData);
  return `
    <div class="tile-grid" style="margin-bottom:20px; align-items:start;">
      ${renderAccountBalancesTile(balancesData)}
      ${tileHtml({
        id: "gross-income-ytd",
        label: "Gross Income — YTD",
        value: months.length > 0 ? formatCurrency(grossIncomeYtd) : "—",
        sourceTags: ["BD"],
        live: months.length > 0,
      })}
      ${tileHtml({
        id: "net-income-ytd",
        label: "Net Income — YTD",
        value: months.length > 0 ? formatCurrency(netIncomeYtd) : "—",
        sourceTags: ["BD"],
        live: months.length > 0,
      })}
      ${renderRpuTile(lastMonth, avg12MoRpu)}
    </div>
  `;
}

// Shortened display names — ADDED 2026-07-26, per Jason directly (exact
// mapping he gave). Falls back to the real Buildium account name for
// anything not on this list, rather than guessing a shortened form for an
// account we haven't been told how to abbreviate.
const ACCOUNT_SHORT_NAMES = {
  "American Express Credit Card": "American Express",
  "Capital One Credit Card": "Capital One",
  "Enterprise- Escrow/Trust": "Escrow/Trust",
  "Enterprise- LHPM": "LHPM",
  "Enterprise- Operating": "Operating",
};

function accountBreakdownRow(a) {
  const label = ACCOUNT_SHORT_NAMES[a.accountName] ?? a.accountName;
  return `<div class="breakdown-row"><span>${label}</span><span>${formatCurrency(a.balance)}</span></div>`;
}

function renderAccountBalancesTile(balancesData) {
  if (!balancesData || balancesData.accounts.length === 0) {
    const message = balancesData ? "No active accounts" : "—";
    return `
      <div class="tile" style="grid-column: span 2; min-width:320px;">
        <div class="tile-top">
          <span class="tile-label">Account Balances</span>
          ${badgeHtml(["BD"], !!balancesData)}
        </div>
        <p class="tile-value not-connected">${message}</p>
      </div>
    `;
  }

  // Two columns — per Jason directly: the 3 "Enterprise-" accounts on the
  // left, the 2 credit card accounts on the right.
  const enterpriseAccounts = balancesData.accounts.filter((a) => a.accountName.startsWith("Enterprise"));
  const otherAccounts = balancesData.accounts.filter((a) => !a.accountName.startsWith("Enterprise"));

  return `
    <div class="tile" style="grid-column: span 2; min-width:320px;">
      <div class="tile-top">
        <span class="tile-label">Account Balances</span>
        ${badgeHtml(["BD"], true)}
      </div>
      <div style="display:flex; gap:20px; margin-top:8px;">
        <div class="breakdown-list account-balances-list" style="flex:1;">${enterpriseAccounts.map(accountBreakdownRow).join("")}</div>
        <div class="breakdown-list account-balances-list" style="flex:1;">${otherAccounts.map(accountBreakdownRow).join("")}</div>
      </div>
    </div>
  `;
}

// UPDATED 2026-07-29, per Jason directly: the "Avg 12 mo" figure moved off
// the tile's own tile-sub line (which made this tile taller than Gross
// Income/Net Income beside it, throwing off the row's alignment) and into
// the badge column instead. CONFIRMED LIVE this tile is only ~150-190px
// wide (same auto-fill(minmax(150px,1fr)) grid as every other tile): "BD"
// + "Avg 12 mo $XXX" + "LIVE" all side by side needed ~126px, leaving so
// little room for the "RPU — Last Month" label that it wrapped to 4+
// lines and blew the tile's height out past its neighbors. Fixed as two
// stacked rows instead (tile-badges-stack) — "BD"/"LIVE" side by side on
// top (tile-badge-row), the note below — which only needs ~28px of
// height, still well under the 53px min-height every tile-top already
// reserves for a 2-line label (see .tile-top's own comment), so this tile
// ends up the exact same height as Gross Income/Net Income, and "$462"
// lines up with them again. Same tile-top/tile-value structure tileHtml()
// produces for its two neighbors, hand-rolled here (like
// renderAccountBalancesTile above it) only because tileHtml has no slot
// for a third badge-row item.
function renderRpuTile(lastMonth, avg12MoRpu) {
  const clickable = !!lastMonth;
  const value = lastMonth && lastMonth.revenuePerUnit !== null ? formatCurrency(lastMonth.revenuePerUnit) : "—";
  const avgHtml = avg12MoRpu !== null ? `<span class="tile-badge-note">Avg 12 mo ${formatCurrency(avg12MoRpu)}</span>` : "";
  return `
    <div class="tile${clickable ? " clickable" : ""}" ${clickable ? `data-tile-id="rpu-last-month"` : ""}>
      <div class="tile-top">
        <span class="tile-label">RPU — Last Month</span>
        <span class="tile-badges tile-badges-stack">
          <span class="tile-badge-row">
            <span class="badge">BD</span>
            ${lastMonth ? `<span class="badge live">LIVE</span>` : ""}
          </span>
          ${avgHtml}
        </span>
      </div>
      <div class="tile-value">${value}</div>
    </div>
  `;
}

// months come back sorted oldest-to-newest (see summarizeMonthlyFinancials
// in src/kpi/financialSummary.ts). REORGANIZED 2026-07-26: the YTD/last-
// month tiles that used to sit directly under each chart moved up into
// the shared top tile row (renderTopTileRow) — this function now renders
// just the 3 "By Year" charts themselves, in the same order.
function renderFinancialCharts(incomeData) {
  if (!incomeData) {
    return `
      <div class="section">
        ${["Gross Income", "Net Income", "Revenue Per Unit"]
          .map(
            (title) => `
          <div class="chart-card">
            <p class="chart-card-title">${title} — By Year</p>
            ${notConnectedBox("Couldn't load", "The monthly financial numbers didn't come back from Buildium just now.")}
          </div>
        `
          )
          .join("")}
      </div>
    `;
  }

  const { months, currentYear, coverageNote, unverifiedNote } = computeFinancialTileValues(incomeData);

  return `
    <div class="section">
      ${months.length === 0 ? `<p class="loading-text">No financial history available yet.</p>` : ""}
      ${coverageNote ? `<p class="tile-sub" style="margin-bottom:10px;">${coverageNote}</p>` : ""}
      <div class="chart-card">
        <p class="chart-card-title">Gross Income — By Year</p>
        ${renderYearOverYearChart(months, "grossIncome", currentYear, "gross-income-chart", formatCurrencyShort)}
      </div>
      <div class="chart-card" style="margin-top:20px;">
        <p class="chart-card-title">Net Income — By Year</p>
        ${renderYearOverYearChart(months, "netIncome", currentYear, "net-income-chart", formatCurrencyShort)}
      </div>
      <div class="chart-card" style="margin-top:20px;">
        <p class="chart-card-title">Revenue Per Unit — By Year</p>
        ${renderYearOverYearChart(months, "revenuePerUnit", currentYear, "rpu-chart", formatCurrencyShort)}
      </div>
      ${unverifiedNote ? `<p class="tile-sub" style="margin-top:12px;">${unverifiedNote}</p>` : ""}
    </div>
  `;
}

function formatCurrencyShort(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  const abs = Math.abs(n);
  if (abs >= 1000) return `${n < 0 ? "-" : ""}$${Math.round(abs / 1000)}k`;
  return formatCurrency(n);
}

// One line chart per metric with MULTIPLE overlapping lines — one per
// year (2018 through today) — all plotted against the same Jan-Dec x-axis
// so seasonal patterns compare year over year, per the visual-parity
// spec. Older years render as light gray/olive; the current year is
// highlighted in blue. Falls back to the flat monthly list if there
// aren't at least 2 distinct years of data yet (a single-year line chart
// wouldn't show the year-over-year comparison this chart type exists for).
function renderYearOverYearChart(months, field, currentYear, canvasId, yFormat) {
  if (months.length === 0) {
    return `<p class="loading-text">No data for this range yet.</p>`;
  }

  const seriesByYear = {};
  months.forEach((m) => {
    const [year, monthNum] = m.month.split("-").map(Number);
    if (!seriesByYear[year]) seriesByYear[year] = new Array(12).fill(null);
    const value = m[field];
    seriesByYear[year][monthNum - 1] = value === null || value === undefined ? null : value;
  });

  const years = Object.keys(seriesByYear);
  if (years.length < 2) {
    // Not enough distinct years yet for a meaningful year-over-year
    // comparison — show the plain month list instead.
    return renderIncomeMonthList(months, field);
  }

  return yearOverYearLineChartHtml({ canvasId, seriesByYear, currentYear, yFormat });
}

// Plain month-by-month list — fallback for when there's under 2 years of
// history (not enough for the year-over-year line chart), or as a simple
// readable alternative. Negative values (Net Income can go negative) are
// styled distinctly per spec via formatCurrency's parenthetical +
// .negative class.
function renderIncomeMonthList(months, field) {
  if (months.length === 0) {
    return `<p class="loading-text">No data for this range yet.</p>`;
  }
  return `
    <div class="breakdown-list">
      ${months
        .map((m) => {
          const value = m[field];
          const isNegative = typeof value === "number" && value < 0;
          return `
        <div class="breakdown-row">
          <span>${formatMonthLabel(m.month)}</span>
          <span class="${isNegative ? "negative" : ""}">${value === null ? "—" : formatCurrency(value)}</span>
        </div>
      `;
        })
        .join("")}
    </div>
  `;
}

function formatMonthLabel(yyyyMm) {
  const [year, month] = yyyyMm.split("-").map(Number);
  const d = new Date(Date.UTC(year, month - 1, 1));
  return d.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

// ADDED 2026-07-29, per Jason directly: "RPU — Last Month" drill-down —
// the trailing 12 completed months, same months the tile's own "Avg 12 mo"
// sub-line averages. Reuses currentIncomeData (already fetched for the
// tile itself) rather than a second /api/ceo-view/income call.
function wireCeoTileClicks() {
  const rpuTile = document.querySelector('[data-tile-id="rpu-last-month"]');
  if (rpuTile) {
    rpuTile.addEventListener("click", () => {
      const { last12Rpu } = computeFinancialTileValues(currentIncomeData);
      openDrillDownModal({
        title: "Revenue Per Unit — Trailing 12 Months",
        columns: [
          { label: "Month", render: (m) => formatMonthLabel(m.month) },
          { label: "Gross Income", render: (m) => formatCurrency(m.grossIncome) },
          { label: "RPU", render: (m) => (m.revenuePerUnit === null ? "—" : formatCurrency(m.revenuePerUnit)) },
        ],
        rows: last12Rpu,
        emptyText: "No completed months of financial history yet.",
      });
    });
  }
}
