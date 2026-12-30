import type { Sql, TransactionSql } from "postgres";
import { scopeOf } from "@/lib/db/scope";
import { APPEND_ONLY, JSON_REFS, TYPED_REFS, readMeta, type SyncMeta, type TableMeta } from "./meta";
import { WEB_NODE, nodeOf } from "./node";
import { retryLater } from "./transient";
import { rebuildDerived } from "./derived";
import type { Row, SnapPos } from "./engine";

/**
 * Links to other rows that no foreign key describes (docs/18 §B3b "Links without a foreign key"): columns whose table
 * depends on another column (TYPED_REFS) and ids inside json (JSON_REFS).
 *
 * - The uid travels beside the raw id. With no uid (an older version sent the row) the raw id is another database's: a
 *   new row gets no link, a row already here keeps its own.
 * - A link that can't be empty (or sits in json, where the key matters) is written as a negative number while it is not
 *   known: it points at nothing, and is told apart from a real id.
 * - A link whose target isn't here yet is kept in sync_links and filled in when the target arrives. The same for an
 *   optional foreign key: a return copied before its bill used to lose it for good.
 * - Rows from before this version hold raw ids of whichever node made them. Each side sends the other the links of its
 *   own rows once (linkPage / applyLinks); until then such a row's links are not vouched for (`trusted`).
 */
type Q = Sql | TransactionSql;
const qi = (n: string) => `"${n.replace(/"/g, '""')}"`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isUid = (u: unknown): u is string => typeof u === "string" && UUID.test(u);

// ---------- where the links of a row are ----------

/** One id in a row. `path` = "" for a column, else where it is in the json ("receipts/0/by"). */
export type Place = { col: string; path: string; table: string; /** the id here; null = empty or a placeholder */ id: string | null; match?: string[]; later: boolean; newOnly: boolean };

/** The table a typed column of this row points at, if any. */
function targetOf(spec: (typeof TYPED_REFS)[string][number], r: Row): string | null {
  return typeof spec.to === "string" ? spec.to : spec.to[String(r[spec.when!])] ?? null;
}

type Slot = { path: string; table: string; prefix: string; value: string; later: boolean; put: (id: string) => void; list: unknown[] | null };
/** Every id in a json value, in the places JSON_REFS names. `put` writes one, keeping its type (number / text / prefix). */
function slots(table: string, col: string, root: unknown): Slot[] {
  const out: Slot[] = [];
  for (const spec of JSON_REFS[table]?.[col] ?? []) {
    const walk = (node: unknown, n: number, path: string[], parents: unknown[]) => {
      if (node == null || typeof node !== "object") return;
      const seg = spec.path[n]!;
      const keys = seg === "[]" ? (Array.isArray(node) ? node.map((_, i) => String(i)) : []) : Array.isArray(node) ? [] : seg === "*" ? Object.keys(node) : seg in node ? [seg] : [];
      const box = node as Record<string, unknown>;
      for (const k of keys) {
        if (n < spec.path.length - 1) { walk(box[k], n + 1, [...path, k], [...parents, node]); continue; }
        if (spec.only && ![...parents, node].some((p) => (p as Row)[spec.only!.field] === spec.only!.is)) continue;
        const raw = box[k];
        const [prefix, to] = typeof spec.to === "string" ? ["", spec.to] : Object.entries(spec.to).find(([p]) => typeof raw === "string" && raw.startsWith(p)) ?? ["", null];
        if (!to || (typeof raw !== "number" && typeof raw !== "string")) continue;
        const value = String(raw).slice(prefix.length);
        if (!/^-?\d+$/.test(value) || value === "0") continue;
        out.push({ path: [...path, k].join("/"), table: to, prefix, value, later: !!spec.later, list: seg === "[]" ? (node as unknown[]) : null,
          put: (id) => { box[k] = typeof raw === "number" ? Number(id) : `${prefix}${id}`; } });
      }
    };
    walk(root, 0, [], []);
  }
  return out;
}

const real = (v: unknown) => (v != null && /^\d+$/.test(String(v)) && String(v) !== "0" ? String(v) : null);
export const hasPlaces = (table: string) => !!TYPED_REFS[table] || !!JSON_REFS[table];

/** Every link of a row (as in this database) that no foreign key describes. */
function placesOf(table: string, r: Row): Place[] {
  const out: Place[] = [];
  for (const spec of TYPED_REFS[table] ?? []) {
    const to = targetOf(spec, r);
    if (to && spec.col in r) out.push({ col: spec.col, path: "", table: to, id: real(r[spec.col]), match: spec.match, later: !!spec.later, newOnly: !!spec.newOnly });
  }
  for (const col of Object.keys(JSON_REFS[table] ?? {})) for (const s of slots(table, col, r[col])) out.push({ col, path: s.path, table: s.table, id: real(s.value), later: s.later, newOnly: false });
  return out;
}

// ---------- whose raw ids are this database's ----------

const okKey = (bid: number) => `links.ok.${Math.trunc(bid)}`;
/** The nodes whose rows here have had their links put right (besides the rows made here). */
export async function linksOk(sql: Q, bid: number): Promise<string[]> {
  const [r] = await sql<{ v: string }[]>`select value as v from sync_meta where key = ${okKey(bid)}`;
  return r ? (JSON.parse(r.v) as string[]) : [];
}
export async function setLinksOk(sql: Q, bid: number, nodes: string[]): Promise<void> {
  const v = JSON.stringify([...new Set(nodes)].sort());
  await sql`insert into sync_meta (key, value) values (${okKey(bid)}, ${v}) on conflict (key) do update set value = excluded.value where sync_meta.value <> excluded.value`;
}
/** One more node whose links are right here now. In one statement: two PCs can finish at the same time. */
async function addLinksOk(sql: Q, bid: number, node: string): Promise<void> {
  await sql`insert into sync_meta (key, value) values (${okKey(bid)}, ${JSON.stringify([node])}) on conflict (key) do update
    set value = (select jsonb_agg(distinct x)::text from jsonb_array_elements(sync_meta.value::jsonb || excluded.value::jsonb) x)`;
}
/** Is a row's raw id one of this database's? Rows made here, and those of nodes whose links were put right. */
async function trusted(sql: Q, bid: number): Promise<{ me: string; ok: (origin: unknown) => boolean }> {
  const me = (await nodeOf(sql as Sql)) ?? WEB_NODE;
  const nodes = new Set([me, ...(await linksOk(sql, bid))]);
  return { me, ok: (o) => nodes.has(o == null ? WEB_NODE : String(o)) }; // no node: made before sync, on the website
}

/** uid of each place's target in this business ("table:id" → uid); a target that fails its `match` is left out. */
async function uidsOf(sql: Q, bid: number, meta: SyncMeta, rows: Row[], places: Place[][]): Promise<(row: number, p: Place) => string | null> {
  const want = new Map<string, Set<string>>();
  for (const ps of places) for (const p of ps) if (p.id && meta.tables.has(p.table)) want.set(p.table, (want.get(p.table) ?? new Set()).add(p.id));
  const found = new Map<string, { u: string; j: Row | null }>();
  for (const [t, ids] of want) {
    const cols = [...new Set(places.flat().filter((p) => p.table === t).flatMap((p) => p.match ?? []))];
    const j = cols.length ? `jsonb_build_object(${cols.map((c) => `'${c}', ${qi(c)}::text`).join(", ")})::text` : "null::text";
    for (const g of await sql.unsafe<{ id: string; u: string; j: string | null }[]>(`select id::text as id, uid::text as u, ${j} as j from ${qi(t)} where id = any($1::bigint[]) and ${scopeOf(t, bid)}`, [[...ids]])) found.set(`${t}:${g.id}`, { u: g.u, j: g.j ? (JSON.parse(g.j) as Row) : null });
  }
  return (n, p) => {
    const f = p.id ? found.get(`${p.table}:${p.id}`) : undefined;
    return f && (p.match ?? []).every((c) => f.j?.[c] != null && String(rows[n]![c]) === String(f.j[c])) ? f.u : null;
  };
}

const typedAs = (table: string, col: string) => TYPED_REFS[table]?.find((s) => s.col === col)?.as;
const setUid = (table: string, out: Row, col: string, path: string, uid: string) => {
  if (path) out[`${col}_uids`] = { ...(out[`${col}_uids`] as Row | undefined), [path]: uid };
  else out[typedAs(table, col) ?? col] = uid; // a foreign key: the uid is the column's value on the wire
};

/** Add the uids of these links to rows about to be sent. `rows` = as they are here, `out` = as they go (engine.ts outbound). */
export async function sendUids(sql: Q, bid: number, meta: SyncMeta, table: string, rows: Row[], out: Row[]): Promise<void> {
  if (!rows.length) return;
  if (hasPlaces(table)) {
    const t = await trusted(sql, bid);
    const places = rows.map((r) => (t.ok(r.origin_node) ? placesOf(table, r) : []));
    if (places.some((p) => p.some((x) => x.id))) {
      const uidOf = await uidsOf(sql, bid, meta, rows, places);
      places.forEach((ps, n) => { for (const p of ps) { const u = uidOf(n, p); if (u) setUid(table, out[n]!, p.col, p.path, u); } });
    }
  }
  // links still open here go on as what they will be, so that nobody takes them for empty
  const open = await sql<{ uid: string; col: string; path: string; ref_uid: string }[]>`select uid::text as uid, col, path, ref_uid::text as ref_uid from sync_links where tbl = ${table} and uid = any(${rows.map((r) => String(r.uid))}::uuid[])`;
  if (!open.length) return;
  const at = new Map(rows.map((r, n) => [String(r.uid), n]));
  for (const l of open) { const n = at.get(l.uid)!; if (unset(rows[n]!, table, l.col, l.path)) setUid(table, out[n]!, l.col, l.path, l.ref_uid); }
}

/** Is this place of a row here empty or a placeholder? (A place that is gone is not.) */
function unset(r: Row, table: string, col: string, path: string): boolean {
  if (!path) return r[col] == null || /^-\d+$/.test(String(r[col]));
  const s = slots(table, col, r[col]).find((x) => x.path === path);
  return !!s && s.value.startsWith("-");
}

// ---------- receiving a row ----------

/** The uid a received row gives for a typed column. */
export function typedUids(table: string, r: Row): Array<{ col: string; table: string; uid: string }> {
  return (TYPED_REFS[table] ?? []).flatMap((s) => { const to = targetOf(s, r), u = r[s.as]; return to && isUid(u) ? [{ col: s.col, table: to, uid: u }] : []; });
}
const jsonUid = (r: Row, col: string, path: string) => { const u = (r[`${col}_uids`] as Row | null | undefined)?.[path]; return isUid(u) ? u : null; };
/** Every (table, uid) a received row names in these links. */
export function linkRefs(table: string, r: Row): Array<[string, string]> {
  const out = typedUids(table, r).map((x): [string, string] => [x.table, x.uid]);
  for (const col of Object.keys(JSON_REFS[table] ?? {})) for (const s of slots(table, col, r[col])) { const u = jsonUid(r, col, s.path); if (u) out.push([s.table, u]); }
  return out;
}

/** A link to fill in when its target arrives. */
export type Late = { col: string; path: string; table: string; uid: string };
/** `keep`: columns whose value here (if the row is here) stays. `ask`: json columns with ids nobody vouches for. */
export type Links = { late: Late[]; keep: Set<string>; ask: Set<string> };

/** A placeholder for a link that isn't known: negative, and different for each row (feedback has one row per source). */
const nothing = (uid: unknown) => `-${parseInt(String(uid).replace(/-/g, "").slice(0, 12), 16) || 1}`;

/**
 * Turn the uids of a received row (`r`) into ids of this database in `out`. "wait" = a link it can't do without points at
 * a row that isn't here yet.
 */
export function receiveUids(m: TableMeta, r: Row, out: Row, idOf: (t: string, u: string) => string | null | undefined, links: Links): "wait" | null {
  for (const spec of TYPED_REFS[m.name] ?? []) {
    const to = targetOf(spec, out);
    if (!to || !(spec.col in out)) continue;
    const uid = isUid(r[spec.as]) ? (r[spec.as] as string) : null;
    if (uid) {
      const id = idOf(to, uid);
      if (id == null && (spec.wait || m.notNull.has(spec.col))) return "wait";
      out[spec.col] = id ?? null;
      if (id == null) links.late.push({ col: spec.col, path: "", table: to, uid });
    } else if (out[spec.col] != null) {
      links.keep.add(spec.col);
      out[spec.col] = m.notNull.has(spec.col) ? nothing(r.uid) : null;
    }
  }
  for (const col of Object.keys(JSON_REFS[m.name] ?? {})) {
    if (out[col] == null || typeof out[col] !== "object") continue;
    out[col] = structuredClone(out[col]); // the received row stays as it came: it may be put in the inbox
    for (const s of slots(m.name, col, out[col])) {
      const uid = jsonUid(r, col, s.path), id = uid ? idOf(s.table, uid) : null;
      if (id != null) { s.put(id); continue; }
      s.put("-1");
      if (uid) links.late.push({ col, path: s.path, table: s.table, uid }); else links.ask.add(col);
    }
  }
  return null;
}

/** Json ids that came without a uid: the row here keeps its own in the same place (a list of ids of another length: the whole list). */
export async function keepJson(tx: Q, table: string, local: Row, cols: Set<string>, bid: number | null): Promise<void> {
  const [here] = await tx.unsafe<{ j: string }[]>(`select jsonb_build_object(${[...cols].map((c) => `'${c}', to_jsonb(${qi(c)})`).join(", ")})::text as j from ${qi(table)} where uid = $1::uuid ${bid == null ? "" : `and ${scopeOf(table, bid)}`}`, [String(local.uid)]);
  if (!here) return;
  const now = JSON.parse(here.j) as Row;
  for (const col of cols) {
    const mine = new Map(slots(table, col, now[col]).map((s) => [s.path, s]));
    const replaced = new Set<unknown[]>();
    for (const s of slots(table, col, local[col])) {
      if (!s.value.startsWith("-")) continue;
      const same = mine.get(s.path);
      if (s.list) {
        if (replaced.has(s.list)) continue;
        const own = [...mine.values()].find((x) => x.list && parent(x.path) === parent(s.path))?.list;
        if (own && own.length !== s.list.length) { s.list.splice(0, s.list.length, ...own); replaced.add(s.list); continue; }
      }
      if (same && same.table === s.table) s.put(same.value);
    }
  }
}
const parent = (path: string) => path.split("/").slice(0, -1).join("/");

/** Remember links whose target isn't here (replacing what was open for this row). */
export async function rememberLate(tx: Q, bid: number, table: string, uid: string, from: string, late: Late[]): Promise<void> {
  for (const l of late) await tx`insert into sync_links (business_id, tbl, uid, col, path, ref_tbl, ref_uid, from_node) values (${bid}, ${table}, ${uid}::uuid, ${l.col}, ${l.path}, ${l.table}, ${l.uid}::uuid, ${from})
    on conflict (tbl, uid, col, path) do update set ref_tbl = excluded.ref_tbl, ref_uid = excluded.ref_uid, from_node = excluded.from_node, at = now()`;
}

/** Fill in the open links whose target is here now. Returns the bills whose parent was filled in (their paid total counts it). */
export async function fillLate(tx: TransactionSql, bid: number, meta: SyncMeta, originFor: (node: string) => Promise<void>): Promise<string[]> {
  const bills: string[] = [];
  for (const { t } of await tx<{ t: string }[]>`select distinct ref_tbl as t from sync_links where business_id = ${bid}`) {
    if (!meta.tables.has(t)) continue;
    const ready = await tx.unsafe<{ tbl: string; uid: string; col: string; path: string; from_node: string; id: string }[]>(`select l.tbl, l.uid::text as uid, l.col, l.path, l.from_node, x.id::text as id from sync_links l
      left join sync_aliases a on a.tbl = l.ref_tbl and a.uid = l.ref_uid join (select id, uid from ${qi(t)} where ${scopeOf(t, bid)}) x on x.uid = coalesce(a.local_uid, l.ref_uid) where l.business_id = $1 and l.ref_tbl = $2`, [String(bid), t]);
    for (const l of ready) {
      const m = meta.tables.get(l.tbl);
      if (m && m.columns.includes(l.col)) {
        await originFor(l.from_node);
        const row = await rowHere(tx, l.tbl, l.uid, bid);
        if (row && unset(row, l.tbl, l.col, l.path)) {
          const ok = await write(tx, l.tbl, l.uid, { [l.col]: put(row, l.tbl, l.col, l.path, l.id) });
          if (ok && l.tbl === "documents" && l.col === "parent_id") bills.push(String(row.id), l.id);
        }
      }
      await tx`delete from sync_links where tbl = ${l.tbl} and uid = ${l.uid}::uuid and col = ${l.col} and path = ${l.path}`;
    }
  }
  return bills;
}

/** The row, locked: its json is read, changed and written back, and an edit saved in between must not be lost. */
async function rowHere(tx: Q, table: string, uid: string, bid: number): Promise<Row | null> {
  const [r] = await tx.unsafe<{ j: string }[]>(`select to_jsonb(t)::text as j from ${qi(table)} t where uid = $1::uuid and ${scopeOf(table, bid)} for update`, [uid]);
  return r ? (JSON.parse(r.j) as Row) : null;
}
/** The column's value with one id in it changed. */
function put(row: Row, table: string, col: string, path: string, id: string): unknown {
  if (!path) return id;
  slots(table, col, row[col]).find((s) => s.path === path)?.put(id);
  return row[col];
}
/** Write link columns of one row. A rule of the database it breaks (one feedback per job) leaves the row as it was. */
async function write(tx: TransactionSql, table: string, uid: string, values: Row): Promise<boolean> {
  const cols = Object.keys(values);
  try {
    await tx.savepoint((sp) => sp.unsafe(`update ${qi(table)} t set ${cols.map((c) => `${qi(c)} = r.${qi(c)}`).join(", ")} from jsonb_populate_record(null::${qi(table)}, $1::text::jsonb) r where t.uid = $2::uuid`, [JSON.stringify(values), uid]));
    return true;
  } catch (e) {
    const again = retryLater(e);
    if (again) throw again;
    console.error("sync link:", table, e instanceof Error ? e.message : e);
    return false;
  }
}

// ---------- the links of rows from before this version ----------

/** The links of one row: column, place, the raw id the sender holds (`v`) and the uid it means. No `v` = an optional foreign key. */
export type LinkRow = { t: string; u: string; l: Array<{ c: string; p?: string; v?: string; ru: string }> };
export const LINK_ROWS = 300;
const SCAN = 2000;

/**
 * A page of links for `peer`: those of the rows made here (or put right here), which the other side holds with this
 * side's raw ids; and, for links set after a row was made, those of the peer's own rows too. Also optional foreign keys
 * that the first copy or an upload may have lost (their target came later). `next` null = that was all.
 */
export async function linkPage(sql: Q, bid: number, peer: string, pos: SnapPos): Promise<{ links: LinkRow[]; next: SnapPos | null }> {
  const meta = await readMeta(sql);
  const t = await trusted(sql, bid);
  const order = new Map(meta.order.map((x, n) => [x, n]));
  const links: LinkRow[] = [];
  let { i, after } = pos;
  let scanned = 0;
  while (i < meta.order.length && links.length < LINK_ROWS && scanned < SCAN * 5) {
    const name = meta.order[i]!, m = meta.tables.get(name)!;
    const fks = APPEND_ONLY.has(name) ? [] : m.refs.filter((r) => !r.local && !m.notNull.has(r.col) && order.get(r.table)! >= order.get(name)!);
    const cols = [...fks.map((r) => r.col), ...(TYPED_REFS[name] ?? []).filter((s) => !s.newOnly).map((s) => s.col), ...Object.keys(JSON_REFS[name] ?? {})];
    if (!cols.length) { i++; after = ZERO; continue; }
    // the website speaks for every row but the peer's own, a PC only for the rows it made
    const got = await sql.unsafe<{ j: string }[]>(`select to_jsonb(t)::text as j from ${qi(name)} t where uid > $1::uuid and ${scopeOf(name, bid)} and (${cols.map((c) => `${qi(c)} is not null`).join(" or ")}) order by uid limit ${SCAN}`, [after]);
    scanned += got.length;
    const rows = got.map((g) => JSON.parse(g.j) as Row);
    const node = (r: Row) => (r.origin_node == null ? WEB_NODE : String(r.origin_node));
    const places = rows.map((r) => (node(r) !== peer && !t.ok(r.origin_node) ? [] : placesOf(name, r).filter((p) => p.id && !p.newOnly && (p.later || (node(r) !== peer && (t.me === WEB_NODE || node(r) === t.me))))));
    const uidOf = await uidsOf(sql, bid, meta, rows, places);
    const fkUid = new Map<string, string>();
    for (const f of fks) {
      const ids = [...new Set(rows.map((r) => real(r[f.col])).filter((x): x is string => !!x))];
      if (ids.length) for (const g of await sql.unsafe<{ id: string; u: string }[]>(`select id::text as id, uid::text as u from ${qi(f.table)} where id = any($1::bigint[]) and ${scopeOf(f.table, bid)}`, [ids])) fkUid.set(`${f.table}:${g.id}`, g.u);
    }
    let last = after;
    let cut = false;
    for (const [n, r] of rows.entries()) {
      if (links.length >= LINK_ROWS) { cut = true; break; }
      const l: LinkRow["l"] = [];
      for (const p of places[n]!) { const u = uidOf(n, p); if (u) l.push({ c: p.col, ...(p.path ? { p: p.path } : {}), v: p.id!, ru: u }); }
      if (node(r) !== peer && (t.me === WEB_NODE || node(r) === t.me)) for (const f of fks) { const u = fkUid.get(`${f.table}:${real(r[f.col])}`); if (u) l.push({ c: f.col, ru: u }); }
      if (l.length) links.push({ t: name, u: String(r.uid), l });
      last = String(r.uid);
    }
    if (cut || rows.length === SCAN) after = last; else { i++; after = ZERO; }
  }
  return { links, next: i < meta.order.length ? { i, after } : null };
}
const ZERO = "00000000-0000-0000-0000-000000000000";

/**
 * Put received links (linkPage) into the rows here. The place is always looked up in the row here, never taken from the
 * sender. It is changed when it is empty or holds no record of this business, or still holds the very id the sender
 * has while the row is one the sender speaks for (it made it; the website speaks for all but this PC's own).
 * `done`: that was the sender's last page, so its rows' links can be passed on from here.
 */
export async function applyLinks(sql: Sql, from: string, rows: LinkRow[], bid: number, done = false): Promise<{ changed: number }> {
  let changed = 0;
  await sql.begin(async (tx) => {
    await tx`select set_config('app.sync_origin', ${from}, true), set_config('app.sync_apply', 'on', true)`;
    await tx`select pg_advisory_xact_lock(hashtext('sync_apply'), ${bid}::int)`; // as engine.ts apply
    const meta = await readMeta(tx);
    const me = (await nodeOf(tx as unknown as Sql)) ?? WEB_NODE;
    const byTable = new Map<string, LinkRow[]>();
    for (const r of rows) if (meta.tables.has(r.t) && isUid(r.u)) byTable.set(r.t, [...(byTable.get(r.t) ?? []), r]);
    const bills: string[] = [];
    for (const [name, list] of byTable) {
      const m = meta.tables.get(name)!;
      const here = new Map((await tx.unsafe<{ u: string; j: string }[]>(`select uid::text as u, to_jsonb(t)::text as j from ${qi(name)} t where uid = any($1::uuid[]) and ${scopeOf(name, bid)} order by uid for update`, [list.map((r) => r.u)])).map((g) => [g.u, JSON.parse(g.j) as Row]));
      const mine = list.filter((r) => here.has(r.u)), cur = mine.map((r) => here.get(r.u)!);
      const places = cur.map((r) => placesOf(name, r));
      const known = await uidsOf(tx, bid, meta, cur, places); // does the id here mean a record of this business?
      const wanted = mine.map((r, n) => r.l.flatMap((l): Array<{ l: LinkRow["l"][number]; fk: boolean; table: string; p?: Place }> => {
        if (!isUid(l.ru)) return [];
        const fk = l.p || typedAs(name, l.c) ? undefined : m.refs.find((x) => x.col === l.c && !x.local && !m.notNull.has(x.col));
        const p = places[n]!.find((x) => x.col === l.c && x.path === (l.p ?? ""));
        return fk ? [{ l, fk: true, table: fk.table }] : p ? [{ l, fk: false, table: p.table, p }] : [];
      }));
      const idOf = await idsOf(tx, bid, wanted.flat().map((w): [string, string] => [w.table, w.l.ru]));
      const again: string[] = [];
      for (const [n, r] of mine.entries()) {
        const row = cur[n]!, origin = row.origin_node == null ? WEB_NODE : String(row.origin_node);
        const speaks = origin === from || (from === WEB_NODE && origin !== me);
        const set: Row = {}, late: Late[] = [];
        for (const { l, fk, table, p } of wanted[n]!) {
          const id = idOf.get(`${table}:${l.ru}`) ?? null;
          if (fk) {
            if (row[l.c] != null || !speaks) continue;
            if (id) { set[l.c] = id; if (name === "documents" && l.c === "parent_id") bills.push(String(row.id), id); } else late.push({ col: l.c, path: "", table, uid: l.ru });
            continue;
          }
          if (id && p!.id === id) continue; // right already
          if (p!.id && known(n, p!) && !(speaks && p!.id === l.v)) continue; // a record of this business, and not the sender's to say
          if (id || l.p || m.notNull.has(l.c)) { const v = put(row, name, l.c, l.p ?? "", id ?? (l.p ? "-1" : nothing(r.u))); set[l.c] = v; row[l.c] = v; } else if (row[l.c] != null) set[l.c] = null;
          if (!id) late.push({ col: l.c, path: l.p ?? "", table, uid: l.ru });
        }
        const wrote = Object.keys(set).length > 0 && (await write(tx, name, r.u, set));
        if (wrote) changed++;
        if (late.length) await rememberLate(tx, bid, name, r.u, from, late);
        if (!wrote && me === WEB_NODE && origin === from && r.l.some((l) => l.v != null)) again.push(r.u);
      }
      // right already, but until now not vouched for: the business's other PCs take the row again, with its links
      if (again.length) await tx`insert into sync_changes (tbl, uid, op, origin) select ${name}, u, 'u', ${from} from unnest(${again}::uuid[]) u`;
    }
    if (bills.length) await rebuildDerived(tx, bid, [], [...new Set(bills)]);
    if (done) await addLinksOk(tx, bid, from);
  });
  return { changed };
}

/** Local ids of (table, uid) pairs, also of a uid that was taken as a row here (sync_aliases). */
async function idsOf(tx: Q, bid: number, pairs: Array<[string, string]>): Promise<Map<string, string>> {
  const out = new Map<string, string>(), want = new Map<string, Set<string>>();
  for (const [t, u] of pairs) want.set(t, (want.get(t) ?? new Set()).add(u));
  for (const [t, us] of want) {
    for (const g of await tx.unsafe<{ u: string; id: string }[]>(`select w.u::text as u, x.id::text as id from unnest($1::uuid[]) w(u) left join sync_aliases a on a.tbl = $2 and a.uid = w.u join (select id, uid from ${qi(t)} where ${scopeOf(t, bid)}) x on x.uid = coalesce(a.local_uid, w.u)`, [[...us], t])) out.set(`${t}:${g.u}`, g.id);
  }
  return out;
}
