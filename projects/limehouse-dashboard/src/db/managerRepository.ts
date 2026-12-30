import { getPool } from "./pool.js";
import type { OwedLease, SavedListing } from "../kpi/portfolioManager.js";

// Unit numbers and listing dates only.
export async function saveListings(listings: SavedListing[]): Promise<void> {
  if (listings.length === 0) return;
  await getPool().query(
    `INSERT INTO dashboard_listing_dates (unit_id, listed_date)
     SELECT * FROM unnest($1::bigint[], $2::date[])
     ON CONFLICT (unit_id, listed_date) DO NOTHING`,
    [listings.map((l) => l.unitId), listings.map((l) => l.listedDate)]
  );
}

export async function getListings(): Promise<SavedListing[]> {
  const { rows } = await getPool().query(
    "SELECT unit_id, listed_date::text AS listed_date FROM dashboard_listing_dates"
  );
  return rows.map((r) => ({ unitId: Number(r.unit_id), listedDate: r.listed_date }));
}

export interface DelinquencyMonth {
  monthEnd: string;
  owed: number;
  rentRoll: number;
  leases: OwedLease[];
}

export async function getDelinquencyMonths(from: string, to: string): Promise<DelinquencyMonth[]> {
  const { rows } = await getPool().query(
    `SELECT month_end::text AS month_end, owed, rent_roll, leases FROM dashboard_month_end_delinquency
      WHERE month_end BETWEEN $1::date AND $2::date ORDER BY month_end`,
    [from, to]
  );
  return rows.map((r) => ({
    monthEnd: r.month_end,
    owed: Number(r.owed),
    rentRoll: Number(r.rent_roll),
    leases: r.leases,
  }));
}

// A saved month is only overwritten when asked: on the day it is measured.
export async function saveDelinquencyMonth(month: DelinquencyMonth, replace: boolean): Promise<void> {
  const onConflict = replace
    ? "DO UPDATE SET owed = EXCLUDED.owed, rent_roll = EXCLUDED.rent_roll, leases = EXCLUDED.leases, saved_at = now()"
    : "DO NOTHING";
  await getPool().query(
    `INSERT INTO dashboard_month_end_delinquency (month_end, owed, rent_roll, leases)
     VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (month_end) ${onConflict}`,
    [month.monthEnd, month.owed, month.rentRoll, JSON.stringify(month.leases)]
  );
}
