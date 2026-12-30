import {
  fetchApplicationProcesses,
  fetchLeaseRenewalProcesses,
  fetchTasks,
  TASK_COMPLETION_ASSIGNEE_EMAIL,
  APPLICATIONS_PROCESS_TYPE_ID,
  LEASE_RENEWAL_PROCESS_TYPE_ID,
  type LeadSimpleProcess,
  type LeadSimpleTask,
  type LeadSimpleResult,
} from "../leadsimple/client.js";
import { nyDateOnly } from "../kpi/businessHours.js";
import {
  responseRows,
  processingRows,
  renewalRows,
  taskRows,
  onTimePercent,
  averageHours,
  type ApplicationRow,
  type ApplicationTiming,
  type RenewalRow,
  type RenewalTiming,
  type TaskRow,
  type TaskTiming,
} from "../kpi/portfolioCoordinator.js";
import { logError } from "../lib/logger.js";

// The role keeps the internal name of the one it replaced, which its LimeHQ
// permission is keyed on.
export const COORDINATOR_ROLE = "portfolio_assistant";
export const COORDINATOR_2027 = "2027-Q1";

// Far enough back for tasks created long before they fall due: a move-in
// creates its Resident Inspect order up to eight months ahead.
const LOOK_BACK_DAYS = 270;
const CACHE_MS = 6 * 60 * 60 * 1000;
// Two quarters refreshed back to back share one pull.
const REUSE_MS = 30 * 60 * 1000;

interface Data {
  from: string;
  takenAt: string;
  loadedAt: number; // when the pull finished
  applications: LeadSimpleProcess[];
  renewals: LeadSimpleProcess[];
  tasks: LeadSimpleTask[];
}

function required<T>(result: LeadSimpleResult<T>): T {
  if (!result.connected || !result.data) throw new Error(result.error ?? "LeadSimple is not available");
  return result.data;
}

// Pulling tasks takes minutes under LeadSimple's rate limit. The scheduled
// refresh and the drill-downs share one pull, and everything read from it is
// judged as of the time it was taken, so the two can't disagree.
let current: Data | null = null;
let pending: { from: string; data: Promise<Data> } | null = null;
let lastFailure: string | null = null;

const covers = (data: { from: string } | null, from: string) => data !== null && data.from <= from;
const age = (data: Data) => Date.now() - Date.parse(data.takenAt);

// First day of the quarter before the one we're in.
function previousQuarterStart(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), Math.floor(now.getUTCMonth() / 3) * 3 - 3, 1)).toISOString().slice(0, 10);
}

// The last good pull stays in use until a new one has fully arrived.
function pull(requested: string): Promise<Data> {
  if (pending && covers(pending, requested)) return pending.data;
  // Don't lose last quarter if it has been looked at.
  const from = current && current.from < requested && current.from >= previousQuarterStart() ? current.from : requested;
  const since = new Date(Date.parse(`${from}T00:00:00Z`) - LOOK_BACK_DAYS * 86_400_000).toISOString().slice(0, 10);
  const takenAt = new Date().toISOString();
  const data = (async () => {
    const applications = required(await fetchApplicationProcesses());
    const renewals = required(await fetchLeaseRenewalProcesses());
    const tasks = required(await fetchTasks(since));
    current = { from, takenAt, loadedAt: Date.now(), applications, renewals, tasks };
    lastFailure = null;
    return current;
  })();
  const mine = { from, data };
  pending = mine;
  const done = () => {
    if (pending === mine) pending = null;
  };
  data.then(done, (err) => {
    lastFailure = err instanceof Error ? err.message : String(err);
    done();
  });
  return data;
}

export class StillLoadingError extends Error {}

// When the records behind the drill-downs were read.
export const recordsTakenAt = (): string | null => current?.takenAt ?? null;

// A drill-down never waits on a pull: it shows the last one, starting a new
// one behind it when that is old or missing.
function loaded(from: string): Data {
  if (!covers(current, from) || age(current!) >= CACHE_MS) {
    pull(from).catch((err) => logError("LeadSimple pull failed", { error: err instanceof Error ? err.message : String(err) }));
  }
  if (!covers(current, from)) {
    throw new StillLoadingError(
      lastFailure
        ? `Couldn't read LeadSimple (${lastFailure}). Trying again; check back shortly.`
        : "Still reading LeadSimple. This can take about 10 minutes; try again shortly."
    );
  }
  return current!;
}

// The Portfolio Associate reads the same pull rather than making a second one.
export const leadSimpleDataNow = (from: string): Data => loaded(from);
export const leadSimpleData = async (periodStart: string): Promise<Data> =>
  covers(current, periodStart) && Date.now() - current!.loadedAt < REUSE_MS ? current! : pull(periodStart);

function tasksByProcess(tasks: LeadSimpleTask[], processTypeId: string): Map<string, LeadSimpleTask[]> {
  const map = new Map<string, LeadSimpleTask[]>();
  for (const t of tasks) {
    if (t.process?.process_type_id !== processTypeId) continue;
    map.set(t.process.id, [...(map.get(t.process.id) ?? []), t]);
  }
  return map;
}

const earliest = (values: Array<string | null>) => values.filter((v): v is string => v !== null).sort()[0] ?? null;
const shortName = (name: string) => name.replace(/^\d+ .*? Process for /, "");

function applicationTimings(data: Data, from: string, to: string): ApplicationTiming[] {
  const byProcess = tasksByProcess(data.tasks, APPLICATIONS_PROCESS_TYPE_ID);
  return data.applications
    .filter((p) => {
      const received = nyDateOnly(p.created_at);
      return received >= from && received <= to;
    })
    .map((p) => {
      const tasks = byProcess.get(p.id) ?? [];
      const completion = tasks.filter((t) => /application complete/i.test(t.description ?? "") && !t.skipped);
      return {
        name: shortName(p.name),
        receivedAt: p.created_at,
        completedAt: earliest(completion.map((t) => t.completed_at)),
        awaitingCompletion: completion.length > 0 && completion.every((t) => t.completed_at === null),
        firstEmailAt: earliest(tasks.filter((t) => t.kind === "email").map((t) => t.completed_at)),
        // These two rely on the task names used in LeadSimple.
        handedOffAt: earliest(tasks.filter((t) => /approved or denied/i.test(t.description ?? "")).map((t) => t.created_at)),
        stageName: p.stage?.name ?? "",
        stageStatus: p.stage?.status ?? "working",
        closedAt: p.closed_at,
      };
    });
}

function renewalTimings(data: Data): RenewalTiming[] {
  const byProcess = tasksByProcess(data.tasks, LEASE_RENEWAL_PROCESS_TYPE_ID);
  return data.renewals
    .filter((p) => p.due_at || (p.stage?.status !== "completed" && p.properties[0]?.unit?.lease_end_date))
    .map((p) => {
      const sent = earliest(
        (byProcess.get(p.id) ?? []).filter((t) => /send offer letter/i.test(t.description ?? "")).map((t) => t.completed_at)
      );
      return {
        name: shortName(p.name),
        processDueDate: p.due_at ? nyDateOnly(p.due_at) : p.properties[0]!.unit!.lease_end_date!,
        unitLeaseEnd: p.properties[0]?.unit?.lease_end_date ?? null,
        stageName: p.stage?.name ?? "",
        stageStatus: p.stage?.status ?? "working",
        closedDate: p.closed_at ? nyDateOnly(p.closed_at) : null,
        offerSentDate: sent ? nyDateOnly(sent) : null,
      };
    });
}

function taskTimings(data: Data): TaskTiming[] {
  return data.tasks
    .filter(
      (t) =>
        t.assignee?.email === TASK_COMPLETION_ASSIGNEE_EMAIL &&
        (t.kind === "todo" || t.kind === "process") &&
        !t.skipped &&
        t.due_at !== null
    )
    .map((t) => ({
      description: t.description ?? t.kind,
      processName: t.process?.name ?? "standalone",
      dueDate: nyDateOnly(t.due_at!),
      completedDate: t.completed_at ? nyDateOnly(t.completed_at) : null,
    }));
}

const responseFrom = (data: Data, from: string, to: string) => responseRows(applicationTimings(data, from, to), data.takenAt);
const processingFrom = (data: Data, from: string, to: string) => processingRows(applicationTimings(data, from, to), data.takenAt);
const renewalsFrom = (data: Data, from: string, to: string) => renewalRows(renewalTimings(data), from, to, nyDateOnly(data.takenAt));
const tasksFrom = (data: Data, from: string, to: string) => taskRows(taskTimings(data), from, to, nyDateOnly(data.takenAt));

export function loadResponseRows(from: string, to: string): ApplicationRow[] {
  return responseFrom(loaded(from), from, to);
}

export function loadProcessingRows(from: string, to: string): ApplicationRow[] {
  return processingFrom(loaded(from), from, to);
}

// Pass the quarter's own end date: offers already sent count before their
// deadline, unsent ones only after it.
export function loadRenewalRows(from: string, to: string): RenewalRow[] {
  return renewalsFrom(loaded(from), from, to);
}

export function loadTaskRows(from: string, to: string): TaskRow[] {
  return tasksFrom(loaded(from), from, to);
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

export async function syncPortfolioCoordinatorKpis(
  write: WriteSnapshot,
  period: string,
  periodStart: string,
  periodEnd: string,
  asOfDate: string
): Promise<void> {
  const data = await leadSimpleData(periodStart);
  const save = async (kpiName: string, target: number, higherIsBetter: boolean, figure: () => number | null) => {
    try {
      const value = figure();
      await write(COORDINATOR_ROLE, kpiName, period, periodStart, periodEnd, value !== null, value, target, higherIsBetter, "lead_simple");
    } catch (err) {
      logError("Portfolio Coordinator KPI failed", { kpiName, period, error: err instanceof Error ? err.message : String(err) });
    }
  };
  await save("Applicant Response Timeliness", 95, true, () => onTimePercent(responseFrom(data, periodStart, asOfDate)));
  await save("Application Processing Time", 48, false, () => averageHours(processingFrom(data, periodStart, asOfDate)));
  await save("Renewal Offer Timeliness", 100, true, () => onTimePercent(renewalsFrom(data, periodStart, periodEnd)));
  await save("Task Completion Rate", 95, true, () => onTimePercent(tasksFrom(data, periodStart, asOfDate)));
}
