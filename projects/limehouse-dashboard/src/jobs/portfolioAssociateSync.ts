import {
  fetchShowingsByScheduledDate,
  fetchProspects,
  fetchCallsForProspect,
  fetchMessagesForProspect,
  type RentEngineProspect,
  type RentEngineResult,
} from "../rentengine/client.js";
import type { LeadSimpleTask } from "../leadsimple/client.js";
import { nyDateOnly } from "../kpi/businessHours.js";
import {
  showingRows,
  inquiryRows,
  readInquiry,
  isSettled,
  needsFinalRead,
  isInspectionTask,
  isResidentInspectOrder,
  type ShowingRow,
  type InquiryRow,
} from "../kpi/portfolioAssociate.js";
import { onTimePercent, taskRows, type TaskRow, type TaskTiming } from "../kpi/portfolioCoordinator.js";
import { getInquiryChecks, saveInquiryCheck, type StoredInquiry } from "../db/inquiryRepository.js";
import { leadSimpleData, leadSimpleDataNow, recordsTakenAt } from "./portfolioCoordinatorSync.js";
import { loadEnv } from "../config/env.js";
import { logError, logWarn } from "../lib/logger.js";

// The role keeps the internal name of the one it replaced, which its LimeHQ
// permission is keyed on.
export const ASSOCIATE_ROLE = "leasing_specialist";
export const ASSOCIATE_2027 = "2027-Q1";
// The Portfolio Associate's LeadSimple account. Change it if the person does:
// their RentEngine showings are matched on the name LeadSimple has for it.
const ASSOCIATE_EMAIL = "alexr@limehousepm.com";

// RentEngine allows 30 requests a minute, shared with the rest of the
// dashboard, so each refresh reads at most this many inquiries (two requests
// each). Anything left over is read at the next one.
const INQUIRIES_PER_RUN = 80;
const RECHECK_MS = 12 * 60 * 60 * 1000;
const CACHE_MS = 30 * 60 * 1000;

function required<T>(result: RentEngineResult<T>): T {
  if (!result.connected || result.data === null || result.error) {
    throw new Error(result.error ?? "RentEngine is not available");
  }
  return result.data;
}

const cache = new Map<string, { at: number; value: Promise<unknown> }>();
function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as Promise<T>;
  const value = load();
  cache.set(key, { at: Date.now(), value });
  value.catch(() => cache.delete(key));
  return value;
}

function associateName(tasks: LeadSimpleTask[]): string {
  const name = tasks.find((t) => t.assignee?.email === ASSOCIATE_EMAIL)?.assignee?.name;
  if (!name) throw new Error("No LeadSimple tasks for the Portfolio Associate's account");
  return name;
}

const showings = (from: string, to: string) =>
  cached(`showings ${from} ${to}`, async () =>
    required(await fetchShowingsByScheduledDate(`${from}T00:00:00Z`, `${to}T23:59:59Z`))
  );

// Inquiries that arrived in the window. Blocklisted contacts aren't owed one.
const prospects = (from: string, to: string) =>
  cached(`prospects ${from} ${to}`, async () => {
    const all = required(await fetchProspects(`${from}T00:00:00Z`, `${to}T23:59:59Z`));
    return all.filter((p) => !/blocklist/i.test(p.status));
  });

// Reads inquiries not yet settled: never-read ones first, then those whose time
// to answer has just run out. Returns how many have still never been read.
async function checkInquiries(list: RentEngineProspect[]): Promise<number> {
  const stored = await getInquiryChecks(list.map((p) => p.id));
  const unread = list.filter((p) => !stored.has(p.id));
  const now = nyDateOnly(new Date().toISOString());
  const overdue = (p: RentEngineProspect) => needsFinalRead(stored.get(p.id)!, now);
  const stale = list
    .filter((p) => {
      const s = stored.get(p.id);
      return s && !s.settled && (overdue(p) || Date.now() - Date.parse(s.checkedAt) >= RECHECK_MS);
    })
    .sort((a, b) =>
      Number(overdue(b)) - Number(overdue(a)) || stored.get(a.id)!.checkedAt.localeCompare(stored.get(b.id)!.checkedAt));
  const today = nyDateOnly(new Date().toISOString());
  const account = loadEnv().RENTENGINE_ACCOUNT_ID!;
  let failedUnread = 0;
  for (const p of [...unread, ...stale].slice(0, INQUIRIES_PER_RUN)) {
    try {
      const contact = readInquiry(
        await fetchMessagesForProspect(p.id, account),
        await fetchCallsForProspect(p.id, account)
      );
      await saveInquiryCheck({ prospectId: p.id, ...contact, settled: isSettled(contact, p.created_at, today) });
    } catch (err) {
      if (!stored.has(p.id)) failedUnread++;
      logWarn("Inquiry check failed", { prospectId: p.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return Math.max(0, unread.length - INQUIRIES_PER_RUN) + failedUnread;
}

const checksFor = (list: RentEngineProspect[], stored: Map<number, StoredInquiry>) =>
  list.flatMap((p) => {
    const s = stored.get(p.id);
    return s ? [{ ...s, createdAt: p.created_at }] : [];
  });

export interface NamedInquiryRow extends InquiryRow {
  name: string;
  source: string;
}

export async function loadShowingRows(from: string, to: string): Promise<ShowingRow[]> {
  const name = associateName(leadSimpleDataNow(from).tasks);
  return showingRows(await showings(from, to), name, from, to, new Date().toISOString());
}

export async function loadInquiryRows(from: string, to: string): Promise<{ rows: NamedInquiryRow[]; notRead: number }> {
  const list = await prospects(from, to);
  const stored = await getInquiryChecks(list.map((p) => p.id));
  const byId = new Map(list.map((p) => [p.id, p]));
  const rows = inquiryRows(checksFor(list, stored)).map((r) => ({
    ...r,
    name: byId.get(r.prospectId)?.name ?? "Unknown",
    source: byId.get(r.prospectId)?.source ?? "",
  }));
  return { rows, notRead: list.length - stored.size };
}

export const taskLabel = (t: LeadSimpleTask) => ({
  description: (t.description ?? t.kind).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(),
  processName: t.process?.name ?? "standalone",
});

export function timings(
  tasks: LeadSimpleTask[],
  include: (t: LeadSimpleTask) => boolean
): Array<TaskTiming & { id: string; createdDate: string }> {
  return tasks
    // Skipped tasks and emails LeadSimple sends by itself are never counted.
    .filter((t) => t.due_at !== null && !t.skipped && !t.auto_send && include(t))
    .map((t) => ({
      ...taskLabel(t),
      id: t.id,
      createdDate: nyDateOnly(t.created_at),
      dueDate: nyDateOnly(t.due_at!),
      completedDate: t.completed_at ? nyDateOnly(t.completed_at) : null,
    }));
}

const rowsFor = (tasks: LeadSimpleTask[], takenAt: string, include: (t: LeadSimpleTask) => boolean, from: string, to: string) =>
  taskRows(timings(tasks, include), from, to, nyDateOnly(takenAt));

const isAssociateTask = (t: LeadSimpleTask) => t.assignee?.email === ASSOCIATE_EMAIL;

export const tasksReadAt = recordsTakenAt;

const taskLoader = (include: (t: LeadSimpleTask) => boolean) => (from: string, to: string): TaskRow[] => {
  const data = leadSimpleDataNow(from);
  return rowsFor(data.tasks, data.takenAt, include, from, to);
};

export const loadInspectionRows = taskLoader(isInspectionTask);
export const loadResidentOrderRows = taskLoader(isResidentInspectOrder);
export const loadAssociateTaskRows = taskLoader(isAssociateTask);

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

export async function syncPortfolioAssociateKpis(
  write: WriteSnapshot,
  period: string,
  periodStart: string,
  periodEnd: string,
  asOfDate: string
): Promise<void> {
  const save = async (kpiName: string, target: number, source: string, figure: () => Promise<number | null>) => {
    try {
      const value = await figure();
      await write(ASSOCIATE_ROLE, kpiName, period, periodStart, periodEnd, value !== null, value, target, true, source);
    } catch (err) {
      logError("Portfolio Associate KPI failed", { kpiName, period, error: err instanceof Error ? err.message : String(err) });
    }
  };

  // LeadSimple first, while the Coordinator's pull is fresh enough to reuse:
  // reading inquiries takes minutes.
  const data = await leadSimpleData(periodStart);
  const tasks = (include: (t: LeadSimpleTask) => boolean) =>
    onTimePercent(rowsFor(data.tasks, data.takenAt, include, periodStart, asOfDate));
  await save("Showings Completed as Scheduled", 95, "rent_engine", async () => {
    const rows = showingRows(
      await showings(periodStart, asOfDate), associateName(data.tasks), periodStart, asOfDate, new Date().toISOString()
    );
    return onTimePercent(rows.filter((r) => !r.excluded));
  });
  await save("New-Management & Move-In Inspections", 100, "lead_simple", async () => tasks(isInspectionTask));
  await save("Resident Inspect Orders", 100, "lead_simple", async () => tasks(isResidentInspectOrder));
  await save("Task Completion Rate", 95, "lead_simple", async () => tasks(isAssociateTask));

  try {
    const list = await prospects(periodStart, asOfDate);
    const notRead = await checkInquiries(list);
    // While much of the quarter is unread, keep the last figure rather than
    // publish a partial one. A few failed reads don't blank it.
    if (notRead <= Math.max(2, Math.ceil(list.length * 0.05))) {
      await save("Inquiry Response", 95, "rent_engine", async () =>
        onTimePercent((await loadInquiryRows(periodStart, asOfDate)).rows)
      );
    }
  } catch (err) {
    logError("Portfolio Associate KPI failed", { kpiName: "Inquiry Response", period, error: err instanceof Error ? err.message : String(err) });
  }
}
