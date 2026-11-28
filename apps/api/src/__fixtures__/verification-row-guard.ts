/**
 * Keeps one `auth.verification` row alive while a test makes it expired on purpose.
 *
 * Integration test files run in parallel on one shared database, and two code paths
 * delete every expired verification row, not only their own: the reset store's
 * `issue()` (`deleteExpiredResetTokens`, every expired `password-reset:` row) and Better
 * Auth's `findVerificationValue` cleanup (every row with `expiresAt < now`). A test that
 * expires a row and then reads it races every other suite's call to either.
 *
 * The guard opens a transaction on its own connection and takes `FOR KEY SHARE` on the
 * row while the row is still live. A DELETE needs `FOR UPDATE` on the row, so a
 * concurrent cleanup blocks until `release()` commits (then deletes the row, which is
 * fine: the test is done with it). Setting `expires_at` is a no-key update (no unique
 * index covers that column), whose lock is compatible with `FOR KEY SHARE`, so the test's
 * own update and plain reads are not blocked.
 *
 * Take the guard before expiring the row, and release it only after the last read of
 * the expired row. Never call code that deletes expired rows (for example `issue()`) in
 * the same test while the guard is held: it waits for the guard, and the test hangs.
 */
import type { Pool } from 'pg';

export interface VerificationRowGuard {
  /** Commits the guard's transaction and returns its connection to the pool. */
  release: () => Promise<void>;
}

export async function guardVerificationRow(
  pool: Pool,
  identifier: string,
): Promise<VerificationRowGuard> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const locked = await client.query(
      'select 1 from auth.verification where identifier = $1 for key share',
      [identifier],
    );
    if (locked.rowCount !== 1) {
      throw new Error(`guardVerificationRow: expected 1 row, locked ${String(locked.rowCount)}`);
    }
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    client.release();
    throw error;
  }
  let released = false;
  return {
    async release() {
      if (released) return;
      released = true;
      try {
        await client.query('commit');
      } finally {
        client.release();
      }
    },
  };
}
