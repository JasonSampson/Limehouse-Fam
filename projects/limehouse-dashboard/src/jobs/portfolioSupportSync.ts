import type { LeadSimpleTask } from "../leadsimple/client.js";
import { nyDateOnly } from "../kpi/businessHours.js";
import { onTimePercent, taskRows, type TaskRow } from "../kpi/portfolioCoordinator.js";
import { finishedMonthEnds, overdueAtMonthEnd, overdueRows, type OverdueRow } from "../kpi/portfolioSupport.js";
import { getMonthEnds, saveMonthEnd } from "../db/monthEndRepository.js";
import { leadSimpleData, leadSimpleDataNow } from "./portfolioCoordinatorSync.js";
import { timings, taskLabel } from "./portfolioAssociateSync.js";
import { logError } from "../lib/logger.js";

// The role keeps the internal name of the one it replaced, which its LimeHQ
// permission is keyed on.
export const SUPPORT_ROLE = "administrative_assistant";
export const SUPPORT_2027 = "2027-Q1";
// The Portfolio Support Specialist's LeadSimple account.
const SUPPORT_EMAIL = "admin@limehousepm.com";

const isSupportTask = (t: LeadSimpleTask) => t.assignee?.email === SUPPORT_EMAIL;

const completionRows = (tasks: LeadSimpleTask[], takenAt: string, from: string, to: string): TaskRow[] =>
  taskRows(timings(tasks, isSupportTask), from, to, nyDateOnly(takenAt));

export function loadSupportTaskRows(from: string, to: string): TaskRow[] {
  const data = leadSimpleDataNow(from);
  return completionRows(data.tasks, data.takenAt, from, to);
}

// Only months already saved: opening the list never saves one.
export async function loadOverdueRows(from: string, to: string): Promise<{ monthEnds: string[]; rows: OverdueRow[] }> {
  const data = leadSimpleDataNow(from);
  const saved = await getMonthEnds(finishedMonthEnds(from, to, nyDateOnly(data.takenAt)));
  const current = new Map(
    data.tasks.map((t) => [
      t.id,
      { ...taskLabel(t), completedDate: t.completed_at ? nyDateOnly(t.completed_at) : null },
    ])
  );
  return { monthEnds: saved.map((m) => m.monthEnd), rows: overdueRows(saved, current) };
}

// Saves any month that has closed since the last refresh, then counts the
// quarter's saved months. Null until a month has closed.
async function overdueFigure(tasks: LeadSimpleTask[], takenAt: string, from: string, to: string): Promise<number | null> {
  const ends = finishedMonthEnds(from, to, nyDateOnly(takenAt));
  const already = new Set((await getMonthEnds(ends)).map((m) => m.monthEnd));
  const dated = timings(tasks, isSupportTask);
  for (const end of ends.filter((e) => !already.has(e))) {
    await saveMonthEnd(end, overdueAtMonthEnd(dated, end));
  }
  const saved = await getMonthEnds(ends);
  return saved.length === 0 ? null : saved.reduce((sum, m) => sum + m.tasks.length, 0);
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

export async function syncPortfolioSupportKpis(
  write: WriteSnapshot,
  period: string,
  periodStart: string,
  periodEnd: string,
  asOfDate: string
): Promise<void> {
  const data = await leadSimpleData(periodStart);
  // Nobody to measure is not the same as nothing overdue.
  const hasTasks = data.tasks.some(isSupportTask);
  if (!hasTasks) logError("No LeadSimple tasks for the Portfolio Support Specialist's account", { period });

  const save = async (
    kpiName: string, target: number, higherIsBetter: boolean, figure: () => number | null | Promise<number | null>
  ) => {
    try {
      const value = hasTasks ? await figure() : null;
      await write(SUPPORT_ROLE, kpiName, period, periodStart, periodEnd, value !== null, value, target, higherIsBetter, "lead_simple");
    } catch (err) {
      logError("Portfolio Support Specialist KPI failed", { kpiName, period, error: err instanceof Error ? err.message : String(err) });
    }
  };

  await save("Task Completion Rate", 95, true, () =>
    onTimePercent(completionRows(data.tasks, data.takenAt, periodStart, asOfDate))
  );
  await save("Overdue Tasks at Month-End", 0, false, () =>
    overdueFigure(data.tasks, data.takenAt, periodStart, asOfDate)
  );
}
