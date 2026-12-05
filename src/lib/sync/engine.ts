import type { Sql, TransactionSql } from "postgres";
import { scopeOf } from "@/lib/db/scope";
import { CLASHES, renamed, uniqueClash } from "./clash";
import { rebuildDerived } from "./derived";
import { REVIEWED, REVIEW_SKIP, same } from "./review-rules";
import { APPEND_ONLY, KEY_COLUMNS, KEY_TABLES, readMeta, type SyncMeta, type TableMeta } from "./meta";

/**
 * The sync engine (docs/18 §B3b) — the same code on the website and on a PC; it only needs a database.
 * Rows travel as their current state (not as SQL), keyed by uid. Integer ids never leave a database: every column
 * that points at another row is sent as that row's uid and turned back into the receiver's own id on arrival (also the
 * id inside a ledger key: "contact:12" → "contact:@<uid>"). A row is applied with an upsert by uid; a row whose parent
 * hasn't arrived yet waits in sync_inbox; a row that breaks a rule here goes to sync_conflicts — except the same thing
 * made on two nodes while apart (a category of the same name: taken as the one here; a SKU already used: saved with a
 * changed SKU and listed — lib/sync/clash.ts). Everything stays inside one business: rows outside it are never read, and nothing received can land
 * outside it.
 */
type Q = Sql | TransactionSql;
export type Row = Record<string, unknown>;
/** One row's change: its current state, or `d` = deleted. */
export type Change = { t: string; u: string; r?: Row; d?: true };
/** A position in a database's change log: a transaction id and a change number (both as text). */
export type Cursor = { x: string; s: string };
export const START: Cursor = { x: "0", s: "0" };

const qi = (n: string) => `"${n.replace(/"/g, '""')}"`;
const ZERO = "00000000-0000-0000-0000-000000000000";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// the row as JSON, numbers as strings (numeric(18,4) must not pass through a JS float)
const rowJson = `(select jsonb_object_agg(k, case when jsonb_typeof(v) = 'number' then to_jsonb(v #>> '{}') else v end) from jsonb_each(to_jsonb(t)) as e(k, v))`;

// ---------- reading ----------

/** Current rows of `uids` in `table` (inside business `bid`), with references turned into uids. */
async function rowsOf(sql: Q, meta: SyncMeta, table: string, uids: string[], bid: number): Promise<Map<string, Row>> {
  const found = await sql.unsafe<{ u: string; j: string }[]>(`select uid::text as u, ${rowJson}::text as j from ${qi(table)} t where uid = any($1::uuid[]) and ${scopeOf(table, bid)}`, [uids]);
  const rows = await outbound(sql, meta.tables.get(table)!, found.map((f) => JSON.parse(f.j) as Row));
  return new Map(found.map((f, n) => [f.u, rows[n]!]));
}

/** Replace local ids with uids in a batch of rows of one table. */
async function outbound(sql: Q, m: TableMeta, rows: Row[]): Promise<Row[]> {
  const want = new Map<string, Set<string>>(); // table → ids
  const need = (t: string, id: string) => { const s = want.get(t) ?? new Set(); s.add(id); want.set(t, s); };
  for (const r of rows) {
    for (const ref of m.refs) if (!ref.local && r[ref.col] != null) need(ref.table, String(r[ref.col]));
    for (const c of KEY_COLUMNS[m.name] ?? []) { const k = parseKeyId(r[c]); if (k) need(KEY_TABLES[k.kind]!, k.id); }
  }
  const uidOf = new Map<string, string>(); // "table:id" → uid
  for (const [t, ids] of want) {
    const got = await sql.unsafe<{ id: string; u: string }[]>(`select id::text as id, uid::text as u from ${qi(t)} where id = any($1::bigint[])`, [[...ids]]);
    for (const g of got) uidOf.set(`${t}:${g.id}`, g.u);
  }
  return rows.map((r) => {
    const out: Row = {};
    for (const c of m.columns) if (c in r) out[c] = r[c];
    for (const ref of m.refs) {
      if (ref.local) { delete out[ref.col]; continue; } // points at something only this node has (a print agent …)
      if (out[ref.col] != null) out[ref.col] = uidOf.get(`${ref.table}:${out[ref.col]}`) ?? null;
    }
    for (const c of KEY_COLUMNS[m.name] ?? []) {
      const k = parseKeyId(out[c]);
      if (k) out[c] = `${k.kind}:@${uidOf.get(`${KEY_TABLES[k.kind]}:${k.id}`) ?? "missing"}${k.rest}`;
    }
    return out;
  });
}

function parseKeyId(v: unknown): { kind: string; id: string; rest: string } | null {
  if (typeof v !== "string") return null;
  const m = /^([a-z_]+):(\d+)(.*)$/.exec(v);
  return m && KEY_TABLES[m[1]!] ? { kind: m[1]!, id: m[2]!, rest: m[3]! } : null;
}

/**
 * Changes after `from` in this database's log, for business `bid`: each row once, as it is now. `include` picks by
 * origin (a PC sends what it made — origin null; the website sends a PC everything that PC didn't send it).
 * Only transactions that have all finished are read, so the cursor never passes one still running.
 */
export async function collect(sql: Q, bid: number, from: Cursor, include: (origin: string | null) => boolean, limit = 1000, meta?: SyncMeta): Promise<{ changes: Change[]; next: Cursor; more: boolean }> {
  meta ??= await readMeta(sql);
  const [{ upto }] = (await sql`select pg_snapshot_xmin(pg_current_snapshot())::text as upto`) as unknown as [{ upto: string }];
  const log = await sql<{ tbl: string; uid: string; op: string; origin: string | null; xid: string; seq: string }[]>`
    select tbl, uid::text as uid, op, origin, xid::text as xid, seq::text as seq from sync_changes
    where (xid, seq) > (${from.x}::xid8, ${from.s}::bigint) and xid < ${upto}::xid8 order by xid, seq limit ${limit}`;
  const more = log.length === limit;
  const next = log.length ? { x: log.at(-1)!.xid, s: log.at(-1)!.seq } : from;
  // the last change of each row decides; rows of tables this version doesn't sync are skipped
  const last = new Map<string, (typeof log)[number]>();
  for (const l of log) if (meta.tables.has(l.tbl)) { last.delete(`${l.tbl}:${l.uid}`); last.set(`${l.tbl}:${l.uid}`, l); }
  const picked = [...last.values()].filter((l) => include(l.origin));
  const byTable = new Map<string, string[]>();
  for (const l of picked) if (l.op !== "d") byTable.set(l.tbl, [...(byTable.get(l.tbl) ?? []), l.uid]);
  const rows = new Map<string, Row>();
  for (const [t, uids] of byTable) for (const [u, r] of await rowsOf(sql, meta, t, uids, bid)) rows.set(`${t}:${u}`, r);
  const changes: Change[] = [];
  for (const l of picked) {
    if (l.op === "d") changes.push({ t: l.tbl, u: l.uid, d: true });
    else { const r = rows.get(`${l.tbl}:${l.uid}`); if (r) changes.push({ t: l.tbl, u: l.uid, r }); } // gone since / another business
  }
  return { changes, next, more };
}

/** Where this database's log is now — a full copy taken from here on is completed by the changes after it. */
export async function logPosition(sql: Q): Promise<Cursor> {
  const [r] = await sql<{ x: string }[]>`select pg_snapshot_xmin(pg_current_snapshot())::text as x`;
  return { x: String(BigInt(r!.x) - BigInt(1)), s: "9223372036854775807" };
}

/** A position in a full copy: table number in parent-first order and the last uid sent from it. */
export type SnapPos = { i: number; after: string };

/** A page of every row of business `bid`, parents first — the first sync of a PC (download) or of a business (upload). */
export async function snapshot(sql: Q, bid: number, pos: SnapPos, limit = 1000, meta?: SyncMeta): Promise<{ changes: Change[]; next: SnapPos | null }> {
  meta ??= await readMeta(sql);
  const changes: Change[] = [];
  let { i, after } = pos;
  while (i < meta.order.length && changes.length < limit) {
    const t = meta.order[i]!;
    const room = limit - changes.length;
    const got = await sql.unsafe<{ u: string; j: string }[]>(`select uid::text as u, ${rowJson}::text as j from ${qi(t)} t where uid > $1::uuid and ${scopeOf(t, bid)} order by uid limit ${room}`, [after]);
    const rows = await outbound(sql, meta.tables.get(t)!, got.map((g) => JSON.parse(g.j) as Row));
    got.forEach((g, n) => changes.push({ t, u: g.u, r: rows[n]! }));
    if (got.length < room) { i++; after = ZERO; } else after = got.at(-1)!.u;
  }
  return { changes, next: i < meta.order.length ? { i, after } : null };
}
export const SNAP_START: SnapPos = { i: 0, after: ZERO };

// ---------- applying ----------

export type ApplyResult = { applied: number; waiting: number; conflicts: number; reviews: number; businessId: number | null; touched: Map<string, Set<string>> };
/**
 * `seen`: how far the sender has read this database's log. A received edit of a record (REVIEWED tables) that was also
 * changed here after that — by anyone but the sender — was made apart: the version here is kept and the two are put
 * to a person (sync_reviews, Settings › Conflicts) instead of the last one to arrive silently winning.
 */
export type ApplyOptions = { seen?: Cursor };

/**
 * Apply changes received from node `from`, inside business `bid` (null = an empty database taking its first copy: the
 * business row in the batch becomes it). One transaction; the changes are logged with origin `from`, so they are not
 * sent back to it.
 */
export async function apply(sql: Sql, from: string, incoming: Change[], bid: number | null, opts: ApplyOptions = {}): Promise<ApplyResult> {
  return sql.begin(async (tx) => {
    await tx`select set_config('app.sync_origin', ${from}, true)`;
    const meta = await readMeta(tx);
    const order = new Map(meta.order.map((t, n) => [t, n]));
    // decisions first (right after the business row): an edit made apart that this batch also brings finds the other
    // node's open review of it and brings it up to date, instead of opening a second one
    if (order.has("sync_reviews")) order.set("sync_reviews", (order.get("businesses") ?? -1) + 0.5);
    // rows still waiting from earlier batches go first; a newer copy of the same row replaces its waiting one. A waiting
    // row keeps the node that sent it: on the website it may land during another PC's upload, and logged as that PC's
    // it would never be sent to that PC (its pull is "everything it didn't send")
    const waiting = await tx<{ tbl: string; uid: string; row: Row | null; from_node: string | null }[]>`select tbl, uid::text as uid, row, from_node from sync_inbox`;
    const all = new Map<string, Change & { from: string }>();
    for (const w of waiting) all.set(`${w.tbl}:${w.uid}`, { t: w.tbl, u: w.uid, ...(w.row ? { r: w.row } : { d: true as const }), from: w.from_node || from });
    for (const c of incoming) if (meta.tables.has(c.t) && UUID.test(c.u)) all.set(`${c.t}:${c.u}`, { ...c, from });
    if (waiting.length) await tx`delete from sync_inbox`;

    const res: ApplyResult = { applied: 0, waiting: 0, conflicts: 0, reviews: 0, businessId: bid, touched: new Map() };
    // the origin the change log records for the next write (app.sync_origin, transaction-local)
    let origin = from;
    const originFor = async (f: string) => { if (f !== origin) { await tx`select set_config('app.sync_origin', ${f}, true)`; origin = f; } };
    const touch = (t: string, id: string) => { const s = res.touched.get(t) ?? new Set(); s.add(id); res.touched.set(t, s); };
    const conflict = async (c: Change & { from: string }, error: string, kind: "rejected" | "renamed" | "merged" = "rejected") => {
      if (kind === "rejected") res.conflicts++;
      await tx`insert into sync_conflicts (tbl, uid, from_node, row, error, kind, resolved_at)
        values (${c.t}, ${c.u}, ${c.from}, ${c.r ? JSON.stringify(c.r) : null}::text::jsonb, ${error.slice(0, 500)}, ${kind}, case when ${kind} = 'merged' then now() end)`;
    };
    // received uids taken as a row here (sync_aliases): "table:uid" → the local row's uid
    const aliases = new Map<string, string>();
    for (const a of await tx<{ tbl: string; uid: string; l: string }[]>`select tbl, uid::text as uid, local_uid::text as l from sync_aliases where uid = any(${[...all.values()].map((c) => c.u)}::uuid[])`) aliases.set(`${a.tbl}:${a.uid}`, a.l);
    const idCache = new Map<string, string | null>(); // "table:uid" → local id (null = not here)
    const scope = (t: string) => (res.businessId == null ? "true" : scopeOf(t, res.businessId));
    async function lookup(t: string, uids: string[]) {
      const ask = uids.filter((u) => !idCache.has(`${t}:${u}`) && UUID.test(u));
      if (!ask.length) return;
      const got = await tx.unsafe<{ u: string; id: string }[]>(`select uid::text as u, id::text as id from ${qi(t)} where uid = any($1::uuid[]) and ${scope(t)}`, [ask]);
      for (const u of ask) idCache.set(`${t}:${u}`, null);
      for (const g of got) idCache.set(`${t}:${g.u}`, g.id);
      const miss = ask.filter((u) => idCache.get(`${t}:${u}`) == null);
      if (!miss.length) return;
      const al = await tx.unsafe<{ u: string; id: string }[]>(`select a.uid::text as u, t.id::text as id from sync_aliases a join ${qi(t)} t on t.uid = a.local_uid where a.tbl = $1 and a.uid = any($2::uuid[]) and ${scope(t)}`, [t, miss]);
      for (const g of al) idCache.set(`${t}:${g.u}`, g.id);
    }

    const pairs: Array<[string, string]> = [];
    const docs = new Set<string>();
    let pending = [...all.values()].filter((c) => c.r).sort((a, b) => order.get(a.t)! - order.get(b.t)!);
    const inBatch = new Set(pending.map((c) => `${c.t}:${c.u}`));
    const deferred = new Set<string>(); // rows put back once for a unique clash (below)
    for (let progress = true; pending.length && progress; ) {
      progress = false;
      // fetch the local ids this pass needs, table by table
      const asks = new Map<string, Set<string>>();
      for (const c of pending) for (const [t, u] of refsOf(meta.tables.get(c.t)!, c.r!)) asks.set(t, (asks.get(t) ?? new Set()).add(u));
      for (const [t, us] of asks) await lookup(t, [...us]);
      const later: typeof pending = [];
      for (const c of pending) {
        const m = meta.tables.get(c.t)!;
        const local = resolve(m, c.r!, (t, u) => idCache.get(`${t}:${u}`));
        if (local === "wait") {
          // its parent is in this batch but not applied yet → next pass; otherwise it waits for a later batch
          if (refsOf(m, c.r!).some(([t, u]) => inBatch.has(`${t}:${u}`) && idCache.get(`${t}:${u}`) == null)) later.push(c);
          else { res.waiting++; await tx`insert into sync_inbox (tbl, uid, from_node, row) values (${c.t}, ${c.u}, ${c.from}, ${JSON.stringify(c.r)}::text::jsonb) on conflict (tbl, uid) do update set row = excluded.row, from_node = excluded.from_node, received_at = now()`; }
          continue;
        }
        const aliased = aliases.get(`${c.t}:${c.u}`);
        if (aliased) local.uid = aliased; // the same thing as a row here: the change lands on that row
        await originFor(c.from);
        // `seen` is how far this batch's sender has read — it says nothing about a waiting row another node sent
        if (opts.seen && c.from === from && REVIEWED[c.t] && res.businessId != null && await editedApart(tx, m, from, opts.seen, c, local, res.businessId)) {
          res.reviews++;
          progress = true;
          continue;
        }
        const cols = m.columns.filter((col) => col in local);
        const set = cols.filter((col) => col !== "uid").map((col) => `${qi(col)} = excluded.${qi(col)}`).join(", ");
        const hasId = m.notNull.has("id");
        const stmt = `insert into ${qi(c.t)} (${cols.map(qi).join(", ")}) select ${cols.map(qi).join(", ")} from jsonb_populate_record(null::${qi(c.t)}, $1::text::jsonb)
          on conflict (uid) do ${APPEND_ONLY.has(c.t) || !set ? "nothing" : `update set ${set}`}
          returning ${hasId ? "id::text" : "uid::text"} as id`;
        try {
          if (res.businessId != null) {
            // a uid that exists here outside this business is never overwritten
            const [o] = await tx.unsafe<{ out: boolean }[]>(`select exists (select 1 from ${qi(c.t)} where uid = $1::uuid) and not exists (select 1 from ${qi(c.t)} where uid = $1::uuid and ${scope(c.t)}) as out`, [String(local.uid)]);
            if (o?.out) { await conflict(c, "belongs to another business"); continue; }
          }
          let out: { id: string }[];
          try {
            out = await tx.savepoint((sp) => sp.unsafe<{ id: string }[]>(stmt, [JSON.stringify(local)]));
          } catch (e) {
            const clash = CLASHES[uniqueClash(e) ?? ""];
            if (!clash || clash.table !== c.t || res.businessId == null) throw e;
            if ("merge" in clash) {
              // made here too, while apart: take the received one as the row here
              const same = await sameRow(tx, c.t, uniqueClash(e)!, clash.merge, local, scope(c.t));
              if (!same) throw e;
              await tx`insert into sync_aliases (tbl, uid, local_uid) values (${c.t}, ${c.u}, ${same.uid}::uuid) on conflict (tbl, uid) do update set local_uid = excluded.local_uid`;
              aliases.set(`${c.t}:${c.u}`, same.uid);
              idCache.set(`${c.t}:${c.u}`, same.id);
              await conflict(c, `"${label(c.r!)}" was also made here — taken as the same one`, "merged");
              res.applied++;
              progress = true;
              continue;
            }
            // a SKU / code already used here — maybe by a row this batch changes too (merged and removed elsewhere): try
            // once more after the rest of the batch, then keep the code this row has here, else save it with a changed one
            if (!deferred.has(`${c.t}:${c.u}`)) { deferred.add(`${c.t}:${c.u}`); later.push(c); progress = true; continue; }
            const col = clash.rename;
            const was = String(local[col] ?? "");
            const [here] = await tx.unsafe<Row[]>(`select ${qi(col)} as v from ${qi(c.t)} where uid = $1::uuid`, [String(local.uid)]);
            local[col] = here && here.v != null && here.v !== was ? here.v : renamed(was, c.from);
            out = await tx.savepoint((sp) => sp.unsafe<{ id: string }[]>(stmt, [JSON.stringify(local)]));
            if (!here) await conflict(c, `${col === "sku" ? "SKU" : "Code"} "${was}" of "${label(c.r!)}" is already used here — saved as "${local[col]}"`, "renamed");
          }
          // what the derived numbers depend on (rebuilt below)
          if (c.t === "stock_movements") pairs.push([String(local.variation_id), String(local.location_id)]);
          if (c.t === "payment_allocations" && local.document_id != null) docs.add(String(local.document_id));
          if (c.t === "documents" && out[0]) { docs.add(out[0].id); if (local.parent_id != null) docs.add(String(local.parent_id)); }
          if (out[0] && hasId) {
            idCache.set(`${c.t}:${c.u}`, out[0].id);
            touch(c.t, out[0].id);
            if (c.t === "businesses" && res.businessId == null) res.businessId = Number(out[0].id);
          }
          res.applied++;
          progress = true;
        } catch (e) {
          // a permission the website has and this app's version doesn't know yet (a module added since): the grant waits
          // in the inbox and lands after this PC updates (boot seeds the new keys) — not dropped as a conflict
          if (c.t === "role_permissions" && (e as { code?: string })?.code === "23503") {
            res.waiting++;
            await tx`insert into sync_inbox (tbl, uid, from_node, row) values (${c.t}, ${c.u}, ${c.from}, ${JSON.stringify(c.r)}::text::jsonb) on conflict (tbl, uid) do update set row = excluded.row, from_node = excluded.from_node, received_at = now()`;
            continue;
          }
          await conflict(c, e instanceof Error ? e.message : String(e));
        }
      }
      pending = later;
    }
    for (const c of pending) { res.waiting++; await tx`insert into sync_inbox (tbl, uid, from_node, row) values (${c.t}, ${c.u}, ${c.from}, ${JSON.stringify(c.r)}::text::jsonb) on conflict (tbl, uid) do update set row = excluded.row, from_node = excluded.from_node`; }

    // deletes, children first
    const deletes = [...all.values()].filter((c) => c.d).sort((a, b) => order.get(b.t)! - order.get(a.t)!);
    for (const c of deletes) {
      if (APPEND_ONLY.has(c.t)) continue;
      await originFor(c.from);
      if (aliases.has(`${c.t}:${c.u}`)) {
        // the other node's copy of a row here was deleted: the row here stays
        await tx`delete from sync_aliases where tbl = ${c.t} and uid = ${c.u}::uuid`;
        res.applied++;
        continue;
      }
      try {
        const gone = await tx.savepoint((sp) => sp.unsafe<Row[]>(`delete from ${qi(c.t)} where uid = $1::uuid and ${scope(c.t)} returning *`, [c.u]));
        if (c.t === "payment_allocations" && gone[0]?.document_id != null) docs.add(String(gone[0].document_id));
        res.applied++;
      } catch (e) { await conflict(c, e instanceof Error ? e.message : String(e)); }
    }
    await originFor(from);
    if (res.businessId != null) await rebuildDerived(tx, res.businessId, pairs, [...docs]);
    return res;
  });
}

/**
 * Was the record `c` (resolved: `local`) also changed here, apart from the sender, since `seen`? If so and some field
 * differs, the version here stays and both values of each differing field go to sync_reviews (as this node's own
 * fact, so it syncs everywhere and is decided once). An open review of the same record is brought up to date.
 */
async function editedApart(tx: TransactionSql, m: TableMeta, from: string, seen: Cursor, c: Change, local: Row, bid: number): Promise<boolean> {
  const uid = String(local.uid);
  const [ch] = await tx`select 1 as x from sync_changes where tbl = ${c.t} and uid = ${uid}::uuid and origin is distinct from ${from}
    and (xid, seq) > (${seen.x}::xid8, ${seen.s}::bigint) limit 1`;
  if (!ch) return false;
  const [cur] = await tx.unsafe<{ j: string }[]>(`select ${rowJson}::text as j from ${qi(c.t)} t where uid = $1::uuid and ${scopeOf(c.t, bid)}`, [uid]);
  if (!cur) return false;
  const here = JSON.parse(cur.j) as Row;
  const skip = new Set([...REVIEW_SKIP, ...REVIEWED[c.t]!]);
  const diff = m.columns.filter((col) => col in local && !skip.has(col) && !same(here[col], local[col]));
  if (!diff.length) return false;
  const [wire] = await outbound(tx, m, [here]);
  const fields = Object.fromEntries(diff.map((col) => [col, { here: wire![col] ?? null, there: c.r![col] ?? null }]));
  const title = String(here.name ?? here.display_name ?? here.doc_no ?? here.short_name ?? here.sku ?? here.code ?? c.t);
  await tx`select set_config('app.sync_origin', '', true)`;
  await tx`with up as (
      update sync_reviews set fields = ${JSON.stringify(fields)}::text::jsonb, here_node = coalesce(sync_node(), 'W'), there_node = ${from}, title = ${title}, created_at = now()
      where business_id = ${bid} and tbl = ${c.t} and row_uid = ${uid}::uuid and kind = 'edit' and status = 'open' returning id)
    insert into sync_reviews (business_id, kind, tbl, row_uid, title, fields, here_node, there_node)
      select ${bid}, 'edit', ${c.t}, ${uid}::uuid, ${title}, ${JSON.stringify(fields)}::text::jsonb, coalesce(sync_node(), 'W'), ${from} where not exists (select 1 from up)`;
  await tx`select set_config('app.sync_origin', ${from}, true)`;
  return true;
}

/** A received row's values (uids, as on the wire) turned into this database's ids — for applying a decided review. */
export async function localValues(tx: Q, table: string, wire: Row, bid: number): Promise<Row | null> {
  const m = (await readMeta(tx)).tables.get(table);
  if (!m) return null;
  const ids = new Map<string, string | null>();
  for (const [t, u] of refsOf(m, wire)) {
    if (ids.has(`${t}:${u}`)) continue;
    const [g] = await tx.unsafe<{ id: string }[]>(`select id::text as id from ${qi(t)} where uid = $1::uuid and ${scopeOf(t, bid)}
      union all select x.id::text from sync_aliases a join ${qi(t)} x on x.uid = a.local_uid where a.tbl = $2 and a.uid = $1::uuid limit 1`, [u, t]);
    ids.set(`${t}:${u}`, g?.id ?? null);
  }
  const r = resolve(m, wire, (t, u) => ids.get(`${t}:${u}`));
  return r === "wait" ? null : r;
}

/** What a row is called, for the Conflicts list. */
const label = (r: Row) => String(r.name ?? r.short_name ?? r.code ?? r.sku ?? r.uid ?? "");

/**
 * The row here that a received row clashed with on unique index `index` (lib/sync/clash.ts `merge`): rows inside the
 * index (its WHERE, e.g. not deleted) and the business, matched by `match` (t = the row here, r = the received one).
 */
async function sameRow(tx: TransactionSql, table: string, index: string, match: string, local: Row, scope: string): Promise<{ uid: string; id: string } | null> {
  const [ix] = await tx<{ pred: string | null }[]>`select pg_get_expr(i.indpred, i.indrelid) as pred from pg_index i join pg_class c on c.oid = i.indexrelid where c.relname = ${index}`;
  const [row] = await tx.unsafe<{ uid: string; id: string }[]>(
    `select t.uid::text as uid, t.id::text as id from (select * from ${qi(table)} where (${ix?.pred ?? "true"}) and ${scope}) t
       cross join jsonb_populate_record(null::${qi(table)}, $1::text::jsonb) r where t.uid <> r.uid and ${match} limit 1`, [JSON.stringify(local)]);
  return row ?? null;
}

/** The (table, uid) pairs a received row points at. */
function refsOf(m: TableMeta, r: Row): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const ref of m.refs) if (!ref.local && typeof r[ref.col] === "string") out.push([ref.table, r[ref.col] as string]);
  for (const c of KEY_COLUMNS[m.name] ?? []) {
    const k = typeof r[c] === "string" ? /^([a-z_]+):@([0-9a-f-]{36})/.exec(r[c] as string) : null;
    if (k && KEY_TABLES[k[1]!]) out.push([KEY_TABLES[k[1]!]!, k[2]!]);
  }
  return out;
}

/** The received row with uids turned into this database's ids; "wait" if a required one isn't here yet. */
function resolve(m: TableMeta, r: Row, idOf: (t: string, u: string) => string | null | undefined): Row | "wait" {
  const out: Row = {};
  for (const c of m.columns) if (c in r) out[c] = r[c];
  for (const ref of m.refs) {
    if (ref.local) { delete out[ref.col]; continue; }
    const u = out[ref.col];
    if (typeof u !== "string") continue;
    const id = idOf(ref.table, u);
    if (id != null) out[ref.col] = id;
    else if (m.notNull.has(ref.col) || ref.table === "businesses") return "wait";
    else out[ref.col] = null; // an optional link to a row this database doesn't have
  }
  for (const c of KEY_COLUMNS[m.name] ?? []) {
    const k = typeof out[c] === "string" ? /^([a-z_]+):@([0-9a-f-]{36}|missing)(.*)$/.exec(out[c] as string) : null;
    if (!k || !KEY_TABLES[k[1]!]) continue;
    const id = k[2] === "missing" ? null : idOf(KEY_TABLES[k[1]!]!, k[2]!);
    if (id == null) return "wait";
    out[c] = `${k[1]}:${id}${k[3]}`;
  }
  return out;
}
