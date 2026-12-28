import { getPool } from "./pool.js";

// Owner payout dates excused for a cause outside our control. Like typed KPI
// figures, rows are never deleted: removing one stamps removed_at, because
// they change a figure used in a year-end review.
export interface PayoutExcuse {
  id: number;
  date: string;
  reason: string;
}

export async function getPayoutExcuses(from: string, to: string): Promise<PayoutExcuse[]> {
  const { rows } = await getPool().query(
    `SELECT id, to_char(payout_date, 'YYYY-MM-DD') AS date, reason FROM dashboard_payout_excuses
     WHERE payout_date BETWEEN $1 AND $2 AND removed_at IS NULL ORDER BY payout_date`,
    [from, to]
  );
  return rows.map((r) => ({ id: Number(r.id), date: r.date, reason: r.reason }));
}

export async function savePayoutExcuse(date: string, reason: string, userId: number): Promise<void> {
  await getPool().query(
    `INSERT INTO dashboard_payout_excuses (payout_date, reason, entered_by) VALUES ($1, $2, $3)
     ON CONFLICT (payout_date) WHERE removed_at IS NULL DO NOTHING`,
    [date, reason, userId]
  );
}

// Returns the excused date, or null if there was no live excuse with that id.
export async function removePayoutExcuse(id: number, userId: number): Promise<string | null> {
  const { rows } = await getPool().query(
    `UPDATE dashboard_payout_excuses SET removed_at = now(), removed_by = $2
     WHERE id = $1 AND removed_at IS NULL RETURNING to_char(payout_date, 'YYYY-MM-DD') AS date`,
    [id, userId]
  );
  return rows[0]?.date ?? null;
}
