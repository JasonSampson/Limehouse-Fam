// Portfolio Support Specialist KPIs (from 2027-Q1). Pure calculations: fetching
// lives in src/jobs/portfolioSupportSync.ts.
import { previousBusinessDay } from "./businessHours.js";
import type { TaskTiming } from "./portfolioCoordinator.js";

export interface DatedTask extends TaskTiming {
  id: string;
  createdDate: string;
}

// What is kept for a closed month: LeadSimple's task number and the due date it
// had then. No names or descriptions.
export interface SavedTask {
  id: string;
  dueDate: string;
}

export interface OverdueRow extends TaskTiming {
  monthEnd: string;
}

// month is "YYYY-MM".
export function lastBusinessDayOfMonth(month: string): string {
  const [year, number] = month.split("-").map(Number);
  return previousBusinessDay(new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 10));
}

// The month-ends in the window whose day is over.
export function finishedMonthEnds(from: string, to: string, today: string): string[] {
  const ends: string[] = [];
  const [year, first] = from.split("-").map(Number);
  for (let i = 0; ; i++) {
    const month = new Date(Date.UTC(year, first - 1 + i, 1)).toISOString().slice(0, 7);
    if (month > to.slice(0, 7)) return ends;
    const end = lastBusinessDayOfMonth(month);
    if (end >= from && end <= to && end < today) ends.push(end);
  }
}

// The role starts clean: anything due before this is never counted.
const COUNTS_FROM = "2027-01-01";

// What was overdue when a month closed: due before that day and not done by the
// end of it. A task still open two month-ends running is counted at both.
export function overdueAtMonthEnd(tasks: DatedTask[], monthEnd: string): SavedTask[] {
  return tasks
    .filter(
      (t) =>
        t.dueDate >= COUNTS_FROM && t.createdDate <= monthEnd && t.dueDate < monthEnd && (t.completedDate === null || t.completedDate > monthEnd)
    )
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .map(({ id, dueDate }) => ({ id, dueDate }));
}

// The saved months with each task's wording and completion as they are now.
export function overdueRows(
  saved: Array<{ monthEnd: string; tasks: SavedTask[] }>,
  current: Map<string, Pick<TaskTiming, "description" | "processName" | "completedDate">>
): OverdueRow[] {
  return saved.flatMap(({ monthEnd, tasks }) =>
    tasks.map(({ id, dueDate }) => ({
      monthEnd,
      dueDate,
      ...(current.get(id) ?? { description: "Not in the records read", processName: "—", completedDate: null }),
    }))
  );
}
