import "server-only";
import type { Sql, TransactionSql } from "postgres";
import { AppError } from "@/lib/errors";
import { readMeta } from "@/lib/sync/meta";
import { localValues } from "@/lib/sync/engine";

/**
 * What a person decides (docs/18 §7g) — sync_reviews, a synced table, so a decision made on any node reaches all:
 * - edit: a record changed on two nodes while apart. The version that reached here first was kept; for every field
 *   that differs the person keeps it or takes the other one.
 * - cancel / change: only the node that made a bill may change it (§B3c). Another node asks it; the owner approves
 *   (cancel runs there) or does the change and marks it done — or, when that PC is lost or switched off, someone with
 *   `sale.take_over` takes the bill over to their own node and changes it there.
 * Not a "use server" file: conflicts-actions.ts wraps these.
 */
type Q = Sql | TransactionSql;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const qi = (n: string) => `"${n.replace(/"/g, '""')}"`;

export type ReviewField = { col: string; here: unknown; there: unknown; hereLabel: string; thereLabel: string };
export type Review = {
  id: number; kind: "edit" | "cancel" | "change"; tbl: string; rowId: number | null; title: string; fields: ReviewField[];
  hereNode: string | null; thereNode: string | null; note: string | null; money: string | null; requestedBy: string | null;
  createdAt: string; owner: string | null; mine: boolean;
};

/** This database's node ("W" on the website). */
export async function thisNode(sql: Q): Promise<string> {
  const [r] = await sql<{ n: string }[]>`select coalesce(sync_node(), 'W') as n`;
  return r!.n;
}
/** May this node change the bill? Its own, or made before it had a node ("L"). */
const ownedHere = (owner: string | null, me: string) => !owner || owner === me || owner === "L";

/** A value as people read it: a reference shows the record's name. */
async function labelOf(sql: Q, refTable: string | undefined, v: unknown): Promise<string> {
  if (v == null || v === "") return "—";
  if (refTable && typeof v === "string" && UUID.test(v)) {
    const [r] = await sql.unsafe<{ l: string | null }[]>(`select coalesce(j->>'name', j->>'display_name', j->>'short_name', j->>'doc_no', j->>'code', j->>'sku') as l
      from (select to_jsonb(t) as j from ${qi(refTable)} t where uid = $1::uuid) x`, [v]);
    return r?.l ?? "(not on this PC yet)";
  }
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

export async function openReviews(sql: Q, bid: number): Promise<Review[]> {
  const rows = await sql<{ id: string; kind: Review["kind"]; tbl: string; row_uid: string; title: string; fields: Record<string, { here: unknown; there: unknown }> | null; here_node: string | null; there_node: string | null; note: string | null; money: string | null; requested_by: string | null; created_at: string }[]>`
    select id::text, kind, tbl, row_uid::text, title, fields, here_node, there_node, note, money, requested_by, created_at::text
    from sync_reviews where business_id = ${bid} and status = 'open' order by created_at desc limit 200`;
  if (!rows.length) return [];
  const meta = await readMeta(sql);
  const me = await thisNode(sql);
  const out: Review[] = [];
  for (const r of rows) {
    const refs = new Map((meta.tables.get(r.tbl)?.refs ?? []).map((x) => [x.col, x.table]));
    const [rec] = await sql.unsafe<{ id: string; owner: string | null }[]>(`select id::text, ${r.tbl === "documents" ? "origin_node" : "null::text"} as owner from ${qi(r.tbl)} where uid = $1::uuid`, [r.row_uid]);
    const fields: ReviewField[] = [];
    for (const [col, v] of Object.entries(r.fields ?? {})) {
      fields.push({ col, here: v.here, there: v.there, hereLabel: await labelOf(sql, refs.get(col), v.here), thereLabel: await labelOf(sql, refs.get(col), v.there) });
    }
    const owner = rec?.owner ?? null;
    out.push({
      id: Number(r.id), kind: r.kind, tbl: r.tbl, rowId: rec ? Number(rec.id) : null, title: r.title, fields,
      hereNode: r.here_node, thereNode: r.there_node, note: r.note, money: r.money, requestedBy: r.requested_by, createdAt: r.created_at,
      owner, mine: r.tbl !== "documents" || ownedHere(owner, me),
    });
  }
  return out;
}

async function openReview(tx: Q, bid: number, id: number) {
  const [r] = await tx<{ kind: Review["kind"]; tbl: string; row_uid: string; fields: Record<string, { here: unknown; there: unknown }> | null; note: string | null; money: string | null }[]>`
    select kind, tbl, row_uid::text, fields, note, money from sync_reviews where id = ${id} and business_id = ${bid} and status = 'open' for update`;
  if (!r) throw new AppError("Already decided — refresh the list");
  return r;
}
async function close(tx: Q, id: number, status: "done" | "rejected", resolution: string, who: string) {
  await tx`update sync_reviews set status = ${status}, resolution = ${resolution.slice(0, 500)}, resolved_by = ${who}, resolved_at = now() where id = ${id}`;
}

/**
 * Decide an edit made apart: `take` = the fields to take from the other version; the rest keep the value shown as
 * "now". Every listed field is written with its chosen value — the record may differ between nodes until decided (the
 * same clash can be seen from both sides), and this makes them one. Saved as an ordinary change, so it reaches every node.
 */
export async function decideEdit(sql: Sql, bid: number, id: number, take: string[], who: string) {
  return sql.begin(async (tx) => {
    const r = await openReview(tx, bid, id);
    if (r.kind !== "edit") throw new AppError("Not an edit to decide");
    const cols = take.filter((c) => r.fields && c in r.fields);
    const all = Object.keys(r.fields ?? {});
    if (all.length) {
      if (r.tbl === "documents") {
        const [d] = await tx<{ o: string | null }[]>`select origin_node as o from documents where uid = ${r.row_uid}::uuid`;
        const me = await thisNode(tx);
        if (!ownedHere(d?.o ?? null, me)) throw new AppError(`This bill belongs to ${d?.o === "W" ? "the website" : `PC ${d?.o}`} — decide it there`);
      }
      const wire = Object.fromEntries(all.map((c) => [c, cols.includes(c) ? r.fields![c]!.there : r.fields![c]!.here]));
      const values = await localValues(tx, r.tbl, wire, bid);
      if (!values) throw new AppError("The other version points at a record this PC doesn't have yet — sync, then try again");
      const set = all.map((c) => `${qi(c)} = x.${qi(c)}`).join(", ");
      await tx.unsafe(`update ${qi(r.tbl)} t set ${set} from jsonb_populate_record(null::${qi(r.tbl)}, $1::text::jsonb) x where t.uid = $2::uuid`, [JSON.stringify(values), r.row_uid]);
    }
    await close(tx, id, "done", cols.length ? `took the other version of: ${cols.join(", ")}` : "kept as it is", who);
  });
}

/** Ask the node that made a bill to cancel it, or to change something (a note says what). */
export async function requestBill(sql: Sql, bid: number, docId: number, kind: "cancel" | "change", note: string | null, money: string | null, who: string) {
  return sql.begin(async (tx) => {
    const [d] = await tx<{ uid: string; doc_no: string | null; o: string | null; status: string }[]>`
      select uid::text, doc_no, origin_node as o, status from documents where id = ${docId} and business_id = ${bid} and type = 'sale'`;
    if (!d) throw new AppError("Bill not found");
    if (d.status === "cancelled") throw new AppError("This bill is already cancelled");
    const me = await thisNode(tx);
    if (ownedHere(d.o, me)) throw new AppError("This bill was made here — change it directly");
    if (kind === "change" && !note?.trim()) throw new AppError("Say what should change", "note");
    const [dup] = await tx`select 1 as x from sync_reviews where business_id = ${bid} and tbl = 'documents' and row_uid = ${d.uid}::uuid and kind = ${kind} and status = 'open'`;
    if (dup) throw new AppError("Already asked — it is waiting on Settings › Conflicts");
    await tx`insert into sync_reviews (business_id, kind, tbl, row_uid, title, here_node, there_node, note, money, requested_by)
      values (${bid}, ${kind}, 'documents', ${d.uid}::uuid, ${`Bill ${d.doc_no ?? ""}`.trim()}, ${d.o ?? "W"}, ${me}, ${note?.trim() || null}, ${money}, ${who})`;
  });
}

/** The request's bill, for the owner approving it (the cancel itself runs through the normal cancel service). */
export async function requestedBill(tx: Q, bid: number, id: number) {
  const r = await openReview(tx, bid, id);
  if (r.kind === "edit") throw new AppError("Not a bill request");
  const [d] = await tx<{ id: string; o: string | null }[]>`select id::text, origin_node as o from documents where uid = ${r.row_uid}::uuid and business_id = ${bid}`;
  if (!d) throw new AppError("The bill isn't on this PC yet — sync, then try again");
  if (!ownedHere(d.o, await thisNode(tx))) throw new AppError(`Only ${d.o === "W" ? "the website" : `PC ${d.o}`} can do this — it made the bill`);
  return { kind: r.kind, docId: Number(d.id), note: r.note, money: (r.money ?? "refund") as "refund" | "advance" | "apply" };
}

export async function closeReview(tx: Q, bid: number, id: number, status: "done" | "rejected", resolution: string, who: string) {
  await openReview(tx, bid, id);
  await close(tx, id, status, resolution, who);
}

/**
 * Take a bill over to this node (its PC is lost, broken or switched off for long): from now on only this node changes
 * it. Every open request for the bill is closed as taken over. If that PC was still billing offline and changes the
 * bill before it hears of this, the two versions come back here as an edit to decide.
 */
export async function takeOverBill(sql: Sql, bid: number, docId: number, who: string) {
  return sql.begin(async (tx) => {
    const me = await thisNode(tx);
    const [d] = await tx<{ uid: string; o: string | null }[]>`select uid::text, origin_node as o from documents where id = ${docId} and business_id = ${bid} for update`;
    if (!d) throw new AppError("Bill not found");
    if (ownedHere(d.o, me)) return { taken: false };
    await tx`select set_config('app.takeover', 'on', true)`;
    await tx`update documents set origin_node = ${me} where id = ${docId}`;
    await tx`select set_config('app.takeover', '', true)`;
    await tx`update sync_reviews set status = 'done', resolution = ${`taken over by ${me === "W" ? "the website" : `PC ${me}`}`}, resolved_by = ${who}, resolved_at = now()
      where business_id = ${bid} and tbl = 'documents' and row_uid = ${d.uid}::uuid and kind in ('cancel', 'change') and status = 'open'`;
    await tx`insert into audit_logs (business_id, entity, entity_id, action, changes) values (${bid}, 'sale', ${docId}, 'taken_over', ${JSON.stringify({ from: d.o, to: me, by: who })}::text::jsonb)`;
    return { taken: true };
  });
}

/** Who owns a bill, when it isn't this node (null = this node may change it). */
export async function billOwner(sql: Q, bid: number, docId: number): Promise<string | null> {
  const [d] = await sql<{ o: string | null }[]>`select origin_node as o from documents where id = ${docId} and business_id = ${bid}`;
  if (!d) return null;
  return ownedHere(d.o, await thisNode(sql)) ? null : d.o;
}
