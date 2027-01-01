import type { Sql } from "postgres";
import { WEB_NODE, nodeOf } from "./node";
import type { Cursor } from "./engine";

/**
 * Trimming the sync log (docs/18 §B3a "Trimming"): `sync_changes` is only a to-send list, so a change every reader has
 * read past is no longer needed. Run nightly in every database (the `db_housekeep` job).
 *
 * - The website's database: its readers are the PCs, each at its cursor in `sync_peers` (written at every pull, and at
 *   the start of a first download). A PC not heard from for PEER_DAYS stops holding the log back; if it comes back,
 *   its pull answers `behind` (it has missed changes) instead of silently skipping them.
 * - A PC's database: its one reader is its own upload, at `sync.state`.push. Nothing is trimmed before it has
 *   uploaded once.
 * - Always kept: the last KEEP_DAYS (the near-instant ping and Settings › Sync's per-day counts read recent rows).
 *
 * Plus links still open after that long, and resolved `sync_conflicts` older than CONFLICT_DAYS (renamed / merged / dismissed — kept for the record only).
 */
export const KEEP_DAYS = 7;
export const PEER_DAYS = 30;
export const CONFLICT_DAYS = 90;
const CHUNK = 10_000;
const PRUNED = "sync.pruned";

export type SyncPruneResult = { changes: number; conflicts: number; upto: Cursor | null };

/** The earliest cursor some reader of this database still needs; null = no bound from readers. */
async function bound(sql: Sql): Promise<{ upto: Cursor | null; skip: boolean }> {
  const node = await nodeOf(sql);
  if (node && node !== WEB_NODE) {
    const [r] = await sql<{ v: string }[]>`select value as v from sync_meta where key = 'sync.state'`;
    const push = r ? (JSON.parse(r.v) as { push?: Cursor }).push : undefined;
    return push ? { upto: push, skip: false } : { upto: null, skip: true }; // not uploaded yet: keep everything
  }
  const [p] = await sql<{ x: string | null; s: string | null }[]>`
    select x, s from sync_peers where at > now() - make_interval(days => ${PEER_DAYS}) order by x::xid8, s::bigint limit 1`;
  return { upto: p?.x != null ? { x: p.x, s: p.s! } : null, skip: false };
}

export async function pruneSync(sql: Sql, now = new Date()): Promise<SyncPruneResult> {
  const out: SyncPruneResult = { changes: 0, conflicts: 0, upto: null };
  const cutoff = new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString();
  const b = await bound(sql);
  if (!b.skip) {
    const upto = b.upto;
    for (let round = 0; round < 1000; round++) {
      const pick = upto
        ? sql`select seq from sync_changes where (xid, seq) <= (${upto.x}::xid8, ${upto.s}::bigint) and at < ${cutoff}::timestamptz limit ${CHUNK}`
        : sql`select seq from sync_changes where at < ${cutoff}::timestamptz limit ${CHUNK}`;
      const [r] = await sql<{ n: number; xid: string; seq: string }[]>`
        with gone as (delete from sync_changes where seq in (${pick}) returning xid, seq),
        top as (select xid, seq from gone order by xid desc, seq desc limit 1)
        select (select count(*) from gone)::int as n, top.xid::text as xid, top.seq::text as seq from top`;
      if (!r?.n) break;
      if (!isBehind({ x: r.xid, s: r.seq }, out.upto)) out.upto = { x: r.xid, s: r.seq };
      out.changes += r.n;
      if (r.n < CHUNK) break;
    }
  }
  if (out.upto) {
    // the furthest change removed: a reader whose cursor is before it has missed changes (services/sync.ts → behind)
    const [prev] = await sql<{ v: string }[]>`select value as v from sync_meta where key = ${PRUNED}`;
    const old = prev ? (JSON.parse(prev.v) as Cursor) : null;
    const keep = old && isBehind(out.upto, old) ? old : out.upto;
    await sql`insert into sync_meta (key, value) values (${PRUNED}, ${JSON.stringify(keep)}) on conflict (key) do update set value = excluded.value`;
  }
  const c = await sql`delete from sync_conflicts where resolved_at < ${new Date(now.getTime() - CONFLICT_DAYS * 86_400_000).toISOString()}::timestamptz`;
  out.conflicts = c.count;
  // links to a row that never came
  await sql`delete from sync_links where at < ${new Date(now.getTime() - CONFLICT_DAYS * 86_400_000).toISOString()}::timestamptz`;
  return out;
}

/** The furthest change trimmed here, if any — a cursor before it has missed changes. */
export async function prunedUpTo(sql: Sql): Promise<Cursor | null> {
  const [r] = await sql<{ v: string }[]>`select value as v from sync_meta where key = ${PRUNED}`;
  return r ? (JSON.parse(r.v) as Cursor) : null;
}

/** Is cursor `c` before what was trimmed (so the changes after it are no longer all here)? */
export function isBehind(c: Cursor, pruned: Cursor | null): boolean {
  if (!pruned) return false;
  const cx = BigInt(c.x), px = BigInt(pruned.x);
  return cx < px || (cx === px && BigInt(c.s) < BigInt(pruned.s));
}
