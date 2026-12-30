import { getPool } from "./pool.js";

// What RentEngine showed for each rental inquiry, kept so each one is only
// read until its result is final (RentEngine allows one prospect at a time).
// Holds RentEngine's prospect number and times only: no names, numbers or
// message text.
export interface StoredInquiry {
  prospectId: number;
  firstContactAt: string | null;
  repliedAt: string | null;
  settled: boolean;
  checkedAt: string;
}

export async function getInquiryChecks(prospectIds: number[]): Promise<Map<number, StoredInquiry>> {
  if (prospectIds.length === 0) return new Map();
  const { rows } = await getPool().query(
    `SELECT prospect_id, first_contact_at, replied_at, settled, checked_at
       FROM dashboard_inquiry_checks WHERE prospect_id = ANY($1::bigint[])`,
    [prospectIds]
  );
  const iso = (value: Date | null) => (value ? new Date(value).toISOString() : null);
  return new Map(
    rows.map((r) => [
      Number(r.prospect_id),
      {
        prospectId: Number(r.prospect_id),
        firstContactAt: iso(r.first_contact_at),
        repliedAt: iso(r.replied_at),
        settled: r.settled,
        checkedAt: iso(r.checked_at)!,
      },
    ])
  );
}

export async function saveInquiryCheck(check: Omit<StoredInquiry, "checkedAt">): Promise<void> {
  await getPool().query(
    `INSERT INTO dashboard_inquiry_checks (prospect_id, first_contact_at, replied_at, settled, checked_at)
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (prospect_id) DO UPDATE
       SET first_contact_at = EXCLUDED.first_contact_at, replied_at = EXCLUDED.replied_at,
           settled = EXCLUDED.settled, checked_at = EXCLUDED.checked_at`,
    [check.prospectId, check.firstContactAt, check.repliedAt, check.settled]
  );
}
