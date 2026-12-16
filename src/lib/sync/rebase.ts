import type { Sql, TransactionSql } from "postgres";
import type { Cursor } from "./engine";

/**
 * A PC's change log after its data was restored from a backup (scripts/desktop-boot.ts). The log is read in order of
 * transaction numbers, and those belong to one PostgreSQL: on a replacement PC they start low again, so what is made
 * there would count as older than what the old PC had already sent, and would never go up. Here the log is numbered
 * again: what was sent stays sent, the rest (and everything made from now on) comes after it.
 *
 * `restoredEarlier`: the restore was done by an app that did not do this, and changes were made since. Only rows with a
 * number this PostgreSQL has not reached are then known to be old; the others are sent (again: an upsert, harmless).
 */
export async function rebaseLog(tx: TransactionSql, opts: { restoredEarlier?: boolean } = {}): Promise<void> {
  const [now] = await tx<{ x: string }[]>`select pg_current_xact_id()::text as x`;
  const [m] = await tx<{ v: string }[]>`select value as v from sync_meta where key = 'sync.state' for update`;
  const st = m ? (JSON.parse(m.v) as { push?: Cursor }) : {};
  const x = now!.x;
  if (!st.push) { await tx`update sync_changes set xid = ${x}::xid8`; return; }
  const old = opts.restoredEarlier ? tx`and xid > ${x}::xid8` : tx``;
  await tx`update sync_changes set xid = case when (xid, seq) <= (${st.push.x}::xid8, ${st.push.s}::bigint) ${old} then '1'::xid8 else ${x}::xid8 end`;
  const [sent] = await tx<{ s: string }[]>`select coalesce(max(seq), 0)::text as s from sync_changes where xid = '1'::xid8`;
  st.push = { x: "1", s: sent!.s };
  await tx`update sync_meta set value = ${JSON.stringify(st)} where key = 'sync.state'`;
}

/** Has this log been sent "further" than this PostgreSQL has counted? Then it came from another one and was not numbered again. */
export async function rebaseIfForeign(sql: Sql, push: Cursor | undefined): Promise<boolean> {
  if (!push) return false;
  const [r] = await sql<{ f: boolean }[]>`select ${push.x}::xid8 >= pg_snapshot_xmax(pg_current_snapshot()) as f`;
  if (!r?.f) return false;
  await sql.begin((tx) => rebaseLog(tx, { restoredEarlier: true }));
  return true;
}
