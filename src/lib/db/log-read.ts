import { sql, type SQL } from "drizzle-orm";
import { dbAt, type Db } from "./client";
import { logTargetById } from "./log";

/**
 * Reading the system log (docs/29 §4). An owner's lines (a business, or 0 = the platform) can be in three places:
 *   main    — audit_logs in the main database: everything from before a log database, or after it was stopped;
 *   waiting — log_outbox in the main database: lines the log database couldn't take yet;
 *   log     — audit_logs in the log database.
 * overLog() runs one query in each, with `from` standing for the table as `a` (the same columns in all three), and
 * hands back each part's rows; the caller merges them. The log database has no users or businesses tables, so names
 * are looked up afterwards. If the log database can't be reached, the other parts still come back, with the reason.
 */
export type LogPart = "main" | "waiting" | "log";

export async function overLog<T extends Record<string, unknown>>(
  owner: number, mainDb: Db, query: (from: SQL, part: LogPart) => SQL,
): Promise<{ parts: Array<{ part: LogPart; rows: T[] }>; unreachable: string | null }> {
  const parts: Array<{ part: LogPart; rows: T[] }> = [
    { part: "main", rows: [...await mainDb.execute<T>(query(sql`audit_logs a`, "main"))] as unknown as T[] },
    { part: "waiting", rows: [...await mainDb.execute<T>(query(sql`(select * from log_outbox where target_business_id = ${owner}) a`, "waiting"))] as unknown as T[] },
  ];
  let unreachable: string | null = null;
  const t = await logTargetById(owner);
  if (t?.url && t.schemaVersion > 0) {
    try {
      parts.push({ part: "log", rows: [...await dbAt(t.url).execute<T>(query(sql`audit_logs a`, "log"))] as unknown as T[] });
    } catch (e) {
      unreachable = e instanceof Error ? (e.cause instanceof Error ? e.cause.message : e.message) : String(e);
    }
  }
  return { parts, unreachable };
}

/** Newest first across parts (created_at, then id), at most `limit`; `more` = there were others. */
export function newestFirst<T extends object>(lists: T[][], limit: number): { rows: T[]; more: boolean } {
  const at = (r: T) => new Date(String((r as { created_at?: unknown }).created_at)).getTime();
  const id = (r: T) => Number((r as { id?: unknown }).id);
  const all = lists.flat().sort((a, b) => (at(b) - at(a)) || (id(b) - id(a)));
  return { rows: all.slice(0, limit), more: all.length > limit };
}

/** `in (1, 2, 3)` for a list of ids (never empty: callers check first). */
export const idList = (ids: number[]) => sql.join(ids.map((i) => sql`${i}`), sql`, `);
