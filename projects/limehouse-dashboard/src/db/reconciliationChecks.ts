import { getPool } from "./pool.js";
import type { ReconciliationCheck } from "../kpi/bookkeeping.js";

// One row per account per business day, holding the latest look that day: the
// hourly check's last pass is how the day ended.
export async function recordChecks(checks: Array<ReconciliationCheck & { bankAccountId: number }>): Promise<void> {
  // All accounts or none, so a half-finished pass can't score a day as clean.
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    for (const check of checks) await recordCheck(client, check);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function recordCheck(
  client: { query: (text: string, values: unknown[]) => Promise<unknown> },
  check: ReconciliationCheck & { bankAccountId: number }
): Promise<void> {
  await client.query(
    `INSERT INTO dashboard_reconciliation_checks
       (check_date, bank_account_id, account_name, reconciled_through, is_current)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (check_date, bank_account_id) DO UPDATE SET
       account_name = EXCLUDED.account_name,
       reconciled_through = EXCLUDED.reconciled_through,
       is_current = EXCLUDED.is_current,
       checked_at = now()`,
    [check.date, check.bankAccountId, check.accountName, check.reconciledThrough, check.isCurrent]
  );
}

export async function getChecks(from: string, to: string): Promise<ReconciliationCheck[]> {
  const { rows } = await getPool().query(
    `SELECT to_char(check_date, 'YYYY-MM-DD') AS date, account_name, to_char(reconciled_through, 'YYYY-MM-DD') AS through, is_current
     FROM dashboard_reconciliation_checks WHERE check_date BETWEEN $1 AND $2
     ORDER BY check_date DESC, account_name`,
    [from, to]
  );
  return rows.map((r) => ({ date: r.date, accountName: r.account_name, reconciledThrough: r.through, isCurrent: r.is_current }));
}
