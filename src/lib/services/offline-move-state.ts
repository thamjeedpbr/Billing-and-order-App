import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Sql } from "postgres";
import { getControlDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { SETUPS } from "@/lib/platform/constants";
import type { ModuleOverrides } from "@/lib/modules/registry";
import { collect, logPosition, START, type Cursor } from "@/lib/sync/engine";
import { isBehind, prunedUpTo } from "@/lib/sync/prune";

/** docs/40 — where a company's move to its shop PC stands, for the services that must not act in the middle of one. */
export type OfflineMove = typeof s.offlineMoves.$inferSelect;

/** The open move, else the finished one or its way back; a cancelled move, and one that came back online, count as none. */
export async function offlineMoveOf(businessId: number): Promise<OfflineMove | null> {
  const [m] = await (await getControlDb()).select().from(s.offlineMoves)
    .where(and(eq(s.offlineMoves.businessId, businessId), inArray(s.offlineMoves.state, ["closing", "finished", "returning"]))).orderBy(desc(s.offlineMoves.id)).limit(1);
  return m ?? null;
}

export async function refuseWhileMoving(businessId: number) {
  const state = (await offlineMoveOf(businessId))?.state;
  if (state === "closing") throw new AppError("This business is moving to its shop PC. Finish or cancel that move first (Plan › Setup › Move to offline).");
  if (state === "returning") throw new AppError("This business is coming back online. Finish or cancel that first (Plan › Setup › Go back online).");
}

const PAGES = 50;
/**
 * Is the business's database really still, and does the PC hold all of it? `settled`: every transaction that could have
 * begun before the website closed has ended (a long save could otherwise land after the PC's last look). `unread`:
 * something in the log that this PC has not read. `sync_peers` is where the PC said it had got to at its last pull.
 */
export async function closingState(sql_: Sql, businessId: number, node: string, closedXid: string | null): Promise<{ settled: boolean; unread: boolean }> {
  if (!closedXid) return { settled: false, unread: true };
  const [r] = await sql_<{ ok: boolean }[]>`select pg_snapshot_xmin(pg_current_snapshot()) >= ${closedXid}::xid8
    and exists (select 1 from sync_closed where business_id = ${businessId}) as ok`;
  const [peer] = await sql_<Cursor[]>`select x, s from sync_peers where node = ${`${businessId}:${node}`}`;
  if (!r?.ok || !peer) return { settled: !!r?.ok, unread: true };
  let at: Cursor = { x: String(peer.x), s: String(peer.s) };
  // other businesses in the same database write on: their changes are read past, only this business's count
  for (let n = 0; n < PAGES; n++) {
    const page = await collect(sql_, businessId, at, (origin) => origin !== node, 1000);
    if (page.changes.length) return { settled: true, unread: true };
    if (!page.more) return { settled: true, unread: false };
    at = page.next;
  }
  return { settled: true, unread: true };
}

/** Close this database for the business (only its PCs' sync may still write) and say which transactions may be older. */
export async function closeData(sql_: Sql, businessId: number): Promise<string> {
  await sql_`insert into sync_closed (business_id) values (${businessId}) on conflict do nothing`;
  // taken after that commit: whatever starts from here on sees the business closed
  const [r] = await sql_<{ x: string }[]>`select pg_snapshot_xmax(pg_current_snapshot())::text as x`;
  return r!.x;
}
export const openData = (sql_: Sql, businessId: number) => sql_`delete from sync_closed where business_id = ${businessId}`;

/** From here the business's data is on its PC. Its old cloud copy, and the saved address of it, stay as they are. */
export async function setTenantOffline(tx: Pick<Awaited<ReturnType<typeof getControlDb>>, "insert">, businessId: number) {
  await tx.insert(s.tenantDatabases).values({ businessId, kind: "offline", status: "ready" })
    .onConflictDoUpdate({ target: s.tenantDatabases.businessId, set: { kind: "offline", updatedAt: sql`now()` } });
}

/** An offline company's setups: its plan stays, but it may only run on its shop PC. */
export const offlineOnlySetups = (planSetups: readonly string[], o: ModuleOverrides | null): ModuleOverrides =>
  ({ ...(o ?? {}), setupsAdd: planSetups.includes("offline_hub") ? [] : ["offline_hub"], setupsRemove: SETUPS.filter((k) => k !== "offline_hub" && planSetups.includes(k)) });

/** The last change made here before the website closed (the log may be trimmed later, so it is noted at Finish). */
export async function lastBeforeClosing(sql_: Sql, closedXid: string | null): Promise<Cursor | null> {
  if (!closedXid) return null;
  const [r] = await sql_<Cursor[]>`select xid::text as x, seq::text as s from sync_changes where xid < ${closedXid}::xid8 order by xid desc, seq desc limit 1`;
  return r ? { x: r.x, s: r.s } : (await prunedUpTo(sql_)) ?? START;
}

/**
 * Where the PC goes on reading once it is back (§6). The usual position stops before any transaction still running in the
 * whole database; here it may go up to the last change there is, since a closed business has none under way.
 */
export async function returnPosition(sql_: Sql): Promise<Cursor> {
  const [r] = await sql_<Cursor[]>`select xid::text as x, seq::text as s from sync_changes order by xid desc, seq desc limit 1`;
  return [r && { x: r.x, s: r.s }, await prunedUpTo(sql_)].reduce<Cursor>((a, b) => (b && isBehind(a, b) ? b : a), await logPosition(sql_));
}
