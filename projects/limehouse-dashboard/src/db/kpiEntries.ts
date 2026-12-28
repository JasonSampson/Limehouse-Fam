import { getPool } from "./pool.js";

// Typed-in KPI figures — see migration 0020 for why they live apart from the
// refreshed snapshots and why nothing is ever deleted.
export interface KpiEntry {
  id: number;
  role: string;
  kpiName: string;
  period: string;
  month: string | null;
  value: number;
  doorsRemoved: number;
  reason: string;
  enteredBy: number;
  enteredAt: string;
}

const COLUMNS = `id, role, kpi_name, period, month, value, doors_removed, reason, entered_by, entered_at`;

function toEntry(r: Record<string, any>): KpiEntry {
  return {
    id: Number(r.id),
    role: r.role,
    kpiName: r.kpi_name,
    period: r.period,
    month: r.month,
    value: Number(r.value),
    doorsRemoved: Number(r.doors_removed),
    reason: r.reason,
    enteredBy: Number(r.entered_by),
    enteredAt: r.entered_at,
  };
}

export async function getLiveEntries(period: string): Promise<KpiEntry[]> {
  const { rows } = await getPool().query(
    `SELECT ${COLUMNS} FROM dashboard_kpi_entries WHERE period = $1 AND removed_at IS NULL ORDER BY month, id`,
    [period]
  );
  return rows.map(toEntry);
}

export async function getLiveEntry(id: number): Promise<KpiEntry | null> {
  const { rows } = await getPool().query(
    `SELECT ${COLUMNS} FROM dashboard_kpi_entries WHERE id = $1 AND removed_at IS NULL`,
    [id]
  );
  return rows[0] ? toEntry(rows[0]) : null;
}

export async function removeEntry(id: number, userId: number): Promise<void> {
  await getPool().query(
    `UPDATE dashboard_kpi_entries SET removed_at = now(), removed_by = $2 WHERE id = $1 AND removed_at IS NULL`,
    [id, userId]
  );
}

export type NewKpiEntry = Omit<KpiEntry, "id" | "enteredAt">;

// Replacing a figure keeps the old row, stamped as removed, in the same
// transaction as the new one.
export async function saveEntry(entry: NewKpiEntry): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE dashboard_kpi_entries SET removed_at = now(), removed_by = $5
       WHERE role = $1 AND kpi_name = $2 AND period = $3 AND COALESCE(month, '') = COALESCE($4, '') AND removed_at IS NULL`,
      [entry.role, entry.kpiName, entry.period, entry.month, entry.enteredBy]
    );
    await client.query(
      `INSERT INTO dashboard_kpi_entries (role, kpi_name, period, month, value, doors_removed, reason, entered_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [entry.role, entry.kpiName, entry.period, entry.month, entry.value, entry.doorsRemoved, entry.reason, entry.enteredBy]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
