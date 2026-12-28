import { getPool } from "./pool.js";
import type { TrackerData } from "../kpi/tracker.js";

export interface TrackerUpload {
  data: TrackerData;
  uploadedAt: string;
}

export async function getLatestTrackerUpload(): Promise<TrackerUpload | null> {
  const { rows } = await getPool().query(
    `SELECT data, uploaded_at FROM dashboard_tracker_uploads ORDER BY id DESC LIMIT 1`
  );
  return rows[0] ? { data: rows[0].data, uploadedAt: rows[0].uploaded_at } : null;
}

export async function saveTrackerUpload(data: TrackerData, userId: number): Promise<void> {
  await getPool().query(`INSERT INTO dashboard_tracker_uploads (data, uploaded_by) VALUES ($1, $2)`, [
    JSON.stringify(data),
    userId,
  ]);
}
