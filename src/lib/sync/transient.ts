import { AppError } from "@/lib/errors";

/**
 * Database errors that say "not now" rather than "this row is wrong" (docs/18 §B3a, "A change that can't be saved"):
 * the database is full or read-only, out of memory or connections, timed out, shut down, or the connection dropped.
 * Sync must not record such a change as rejected (`sync_conflicts`) and move past it — the sender's cursor would go
 * past it and it would never arrive. The whole batch fails instead and is sent again on the next run.
 */
// Postgres SQLSTATE classes: 08 connection, 53 insufficient resources (disk full, out of memory, too many
// connections), 57 operator intervention (statement timeout, shutdown), 58 system error (I/O)
const CLASSES = ["08", "53", "57", "58"];
// read-only transaction (e.g. a full Supabase database), serialization failure, deadlock, lock not available
const CODES = new Set(["25006", "40001", "40P01", "55P03"]);
// the postgres client's own and the OS's connection errors
const CLIENT = new Set(["CONNECTION_CLOSED", "CONNECTION_ENDED", "CONNECTION_DESTROYED", "CONNECT_TIMEOUT", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "EHOSTUNREACH", "ENETUNREACH"]);

/** Is this error (or one of its causes) a temporary database problem? */
export function isTransientDbError(e: unknown): boolean {
  for (let x = e, n = 0; x && n < 5; x = (x as { cause?: unknown }).cause, n++) {
    const code = (x as { code?: unknown }).code;
    if (typeof code !== "string") continue;
    if (CODES.has(code) || CLIENT.has(code) || (/^[0-9A-Z]{5}$/.test(code) && CLASSES.includes(code.slice(0, 2)))) return true;
  }
  return false;
}

/** The error to fail a sync batch with, so it is sent again later; null = not a temporary problem. */
export function retryLater(e: unknown): AppError | null {
  if (!isTransientDbError(e)) return null;
  const err = new AppError("The database couldn't save the synced changes right now (full, read-only or busy). Nothing is lost — it will try again.");
  (err as { cause?: unknown }).cause = e;
  return err;
}
