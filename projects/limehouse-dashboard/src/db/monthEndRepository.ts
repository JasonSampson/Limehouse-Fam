import { getPool } from "./pool.js";
import type { SavedTask } from "../kpi/portfolioSupport.js";

// The tasks that were overdue when each month closed, so the count can't change
// afterwards. LeadSimple task numbers and due dates only.
export async function getMonthEnds(monthEnds: string[]): Promise<Array<{ monthEnd: string; tasks: SavedTask[] }>> {
  if (monthEnds.length === 0) return [];
  const { rows } = await getPool().query(
    `SELECT month_end::text AS month_end, tasks FROM dashboard_month_end_overdue
      WHERE month_end = ANY($1::date[]) ORDER BY month_end`,
    [monthEnds]
  );
  return rows.map((r) => ({ monthEnd: r.month_end, tasks: r.tasks }));
}

// The first save stands.
export async function saveMonthEnd(monthEnd: string, tasks: SavedTask[]): Promise<void> {
  await getPool().query(
    `INSERT INTO dashboard_month_end_overdue (month_end, tasks) VALUES ($1, $2::jsonb)
     ON CONFLICT (month_end) DO NOTHING`,
    [monthEnd, JSON.stringify(tasks)]
  );
}
