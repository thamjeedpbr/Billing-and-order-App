import "server-only";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { ulid } from "ulid";
import { AppError } from "@/lib/errors";
import { EXTRA_REFS } from "@/lib/sync/meta";
import { nextNumber } from "./numbering";
import { issueStock, receiveStock, type Tx } from "./stock";
import { logEvent } from "@/lib/db/log";

/**
 * Conflicts (docs/18 §9, B3d): what two nodes made while apart that is really one thing, and the stock sold past zero.
 * - Possible duplicates are a live look at the data, not stored flags: products with the same name or barcode,
 *   customers with the same mobile number. "Not duplicates" is remembered by the group (businesses.settings
 *   .dismissed_duplicates — synced with the business row), so a group comes back only if its members change.
 * - Merge keeps one record and folds the other into it, in a way every node can take as plain synced rows: references
 *   are re-pointed, the other one is soft-deleted, stock moves on a stock adjustment, and it is all in the audit log.
 * - Bills never need merging: each PC numbers from its own series (docs/18 §B3c).
 *
 * Not a "use server" file: the actions in conflicts-actions.ts wrap these.
 */
type Ctx = { businessId: number; userId: number; fyStartMonth: number };

export type DupItem = { id: number; name: string; detail: string; origin: string | null; uid: string };
export type DupGroup = { key: string; kind: "product" | "customer"; reason: string; items: DupItem[] };

/** The group's key: its kind and members (by uid, so it means the same on every node). */
const groupKey = (kind: string, uids: string[]) => `${kind}:${[...uids].sort().join(",")}`;

async function dismissed(tx: Tx, businessId: number): Promise<Set<string>> {
  const [b] = await tx.execute<{ d: string[] | null }>(sql`select settings->'dismissed_duplicates' as d from businesses where id = ${businessId}`);
  return new Set(Array.isArray(b?.d) ? b.d : []);
}

export async function duplicateGroups(tx: Tx, businessId: number): Promise<DupGroup[]> {
  const products = await tx.execute<{ reason: string; label: string; ids: number[] }>(sql`
    select 'same name' as reason, min(name) as label, array_agg(id order by id) as ids from products
      where business_id = ${businessId} and deleted_at is null group by lower(btrim(name)) having count(*) > 1
    union all
    select 'same barcode', min(v.barcode), array_agg(distinct v.product_id) from variations v join products p on p.id = v.product_id
      where v.business_id = ${businessId} and v.deleted_at is null and p.deleted_at is null and coalesce(btrim(v.barcode), '') <> ''
      group by btrim(v.barcode) having count(distinct v.product_id) > 1`);
  const customers = await tx.execute<{ label: string; ids: number[] }>(sql`
    select min(mobile) as label, array_agg(id order by id) as ids from contacts
      where business_id = ${businessId} and deleted_at is null and not is_default and not ecom_test and kind in ('customer', 'both')
        and length(regexp_replace(mobile, '\\D', '', 'g')) >= 6
      group by right(regexp_replace(mobile, '\\D', '', 'g'), 10) having count(*) > 1`);
  const pIds = [...new Set(products.flatMap((g) => g.ids.map(Number)))];
  const cIds = [...new Set(customers.flatMap((g) => g.ids.map(Number)))];
  const pRows = pIds.length ? await tx.execute<{ id: number; name: string; sku: string; origin_node: string | null; uid: string; stock: string }>(sql`
    select p.id, p.name, p.sku, p.origin_node, p.uid::text as uid,
      coalesce((select sum(sl.qty_on_hand) from stock_levels sl where sl.product_id = p.id), 0)::text as stock
    from products p where p.id in ${pIds}`) : [];
  const cRows = cIds.length ? await tx.execute<{ id: number; display_name: string; mobile: string; code: string | null; origin_node: string | null; uid: string }>(sql`
    select id, display_name, mobile, code, origin_node, uid::text as uid from contacts where id in ${cIds}`) : [];
  const pBy = new Map(pRows.map((r) => [Number(r.id), r]));
  const cBy = new Map(cRows.map((r) => [Number(r.id), r]));
  const skip = await dismissed(tx, businessId);
  const out: DupGroup[] = [];
  const seen = new Set<string>();
  for (const g of products) {
    const items = g.ids.map((id) => pBy.get(Number(id))!).filter(Boolean).map((r) => ({ id: Number(r.id), name: r.name, detail: `SKU ${r.sku} · stock ${new Decimal(r.stock).toString()}`, origin: r.origin_node, uid: r.uid }));
    const key = groupKey("product", items.map((i) => i.uid));
    if (items.length < 2 || skip.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, kind: "product", reason: `${g.reason}: ${g.label}`, items });
  }
  for (const g of customers) {
    const items = g.ids.map((id) => cBy.get(Number(id))!).filter(Boolean).map((r) => ({ id: Number(r.id), name: r.display_name, detail: [r.mobile, r.code].filter(Boolean).join(" · "), origin: r.origin_node, uid: r.uid }));
    const key = groupKey("customer", items.map((i) => i.uid));
    if (items.length < 2 || skip.has(key)) continue;
    out.push({ key, kind: "customer", reason: `same mobile: ${g.label}`, items });
  }
  return out;
}

/** "Not duplicates": remember the group so it isn't listed again (until its members change). */
export async function dismissDuplicate(tx: Tx, businessId: number, key: string) {
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{dismissed_duplicates}',
    (select to_jsonb(array(select distinct x from unnest(coalesce(array(select jsonb_array_elements_text(settings->'dismissed_duplicates')), '{}') || array[${key}::text]) as x))))
    where id = ${businessId}`);
}

/** Stock below zero after sales on two nodes (each sold what it saw): to count and adjust. */
export async function oversold(tx: Tx, businessId: number) {
  return tx.execute<{ variation_id: number; location_id: number; product_id: number; product: string; variation: string; location: string; qty: string }>(sql`
    select sl.variation_id, sl.location_id, sl.product_id, p.name as product, v.name as variation, l.name as location, sl.qty_on_hand::text as qty
    from stock_levels sl join variations v on v.id = sl.variation_id join products p on p.id = sl.product_id join locations l on l.id = sl.location_id
    where p.business_id = ${businessId} and p.manage_stock and p.deleted_at is null and v.deleted_at is null and sl.qty_on_hand < 0
    order by p.name, v.name, l.name`);
}

// ---------- merging ----------

/** Synced tables (and their column) that point at `target` — foreign keys plus the references without one. */
async function refsTo(tx: Tx, target: string, all = false): Promise<Array<{ table: string; col: string }>> {
  const fks = await tx.execute<{ t: string; c: string }>(sql`
    select cl.relname as t, a.attname as c from pg_constraint k join pg_class cl on cl.oid = k.conrelid join pg_class rc on rc.oid = k.confrelid
    join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
    where k.contype = 'f' and array_length(k.conkey, 1) = 1 and rc.relname = ${target}
      and (${all} or exists (select 1 from pg_trigger g where g.tgrelid = k.conrelid and g.tgname = 'sync_capture'))`);
  const out = fks.map((f) => ({ table: f.t, col: f.c }));
  for (const [t, cols] of Object.entries(EXTRA_REFS)) for (const [c, ref] of Object.entries(cols)) if (ref === target && !out.some((o) => o.table === t && o.col === c)) out.push({ table: t, col: c });
  return out;
}

const qi = (n: string) => `"${n.replace(/"/g, '""')}"`;

/**
 * Point `table.col` rows at `to` instead of `from`. A row that would then break a unique rule (the kept record already
 * has its own: a price for that price group, a stop on that round) stays on the merged one — nothing is deleted.
 */
async function repoint(tx: Tx, table: string, col: string, from: number, to: number) {
  try {
    await tx.transaction((sp) => sp.execute(sql.raw(`update ${qi(table)} set ${qi(col)} = ${Math.trunc(to)} where ${qi(col)} = ${Math.trunc(from)}`)));
  } catch {
    // row by row (by its physical row id: local-only tables have no uid)
    const rows = await tx.execute<{ r: string }>(sql.raw(`select ctid::text as r from ${qi(table)} where ${qi(col)} = ${Math.trunc(from)}`));
    for (const r of rows) {
      try { await tx.transaction((sp) => sp.execute(sql`update ${sql.raw(qi(table))} set ${sql.raw(qi(col))} = ${to} where ctid = ${r.r}::tid`)); }
      catch { /* keeps pointing at the merged record */ }
    }
  }
}

/** History that stays as it happened: bills and stock keep naming the product they were made with. */
const PRODUCT_HISTORY = new Set(["document_lines", "stock_movements", "stock_layers", "stock_layer_allocations", "kitchen_ticket_lines", "audit_logs", "variations"]);

type Var = { id: number; name: string; own: boolean };

/**
 * Merge product `fromId` into `intoId`: variations are paired (one each, or by name — every variation of the merged
 * product needs a partner), stock at each location moves across on a stock adjustment (batch by batch, at its cost;
 * stock sold below zero moves as such), prices / recipes / racks / … are re-pointed, and the merged product is
 * soft-deleted. Bills and stock history keep pointing at it (its name still prints on old bills).
 */
export async function mergeProductsTx(tx: Tx, c: Ctx, intoId: number, fromId: number, opts: { purge?: boolean } = {}) {
  if (intoId === fromId) throw new AppError("Pick two different products");
  const ps = await tx.execute<{ id: number; name: string; manage_stock: boolean }>(sql`
    select id, name, manage_stock from products where id in (${intoId}, ${fromId}) and business_id = ${c.businessId} and deleted_at is null for update`);
  const into = ps.find((p) => Number(p.id) === intoId), from = ps.find((p) => Number(p.id) === fromId);
  if (!into || !from) throw new AppError("One of the products is gone — refresh the list");
  const vars = async (pid: number) => (await tx.execute<{ id: number; name: string; own: boolean }>(sql`
    select id, name, (base_variation_id is null or own_stock) as own from variations where product_id = ${pid} and deleted_at is null order by id`)).map((v) => ({ ...v, id: Number(v.id) }));
  const [va, vb] = [await vars(intoId), await vars(fromId)];
  const pairs: Array<[Var, Var]> = [];
  if (va.length === 1 && vb.length === 1) pairs.push([vb[0]!, va[0]!]);
  else for (const b of vb) {
    const a = va.find((x) => x.name.trim().toLowerCase() === b.name.trim().toLowerCase());
    if (!a) throw new AppError(`"${from.name}" has the variation "${b.name}", which "${into.name}" doesn't — add it there first`);
    pairs.push([b, a]);
  }

  // "merge and delete" only for a product with no stock history: the stock ledger is append-only (docs/03 §6), so a
  // product with movements can't lose them — that one is merged and hidden, as without purge
  const purge = !!opts.purge && !(await tx.execute(sql`select 1 from stock_movements where product_id = ${fromId} limit 1`)).length;
  const at = new Date();
  if (from.manage_stock) {
    const docs = new Map<number, { id: number; n: number }>();
    const docFor = async (locationId: number) => {
      let d = docs.get(locationId);
      if (!d) {
        const docNo = await nextNumber(tx as never, { businessId: c.businessId, locationId, docType: "stock_adjustment", fyStartMonth: c.fyStartMonth });
        const [row] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, type, status, doc_no, doc_date, finalised_at, location_id, created_by, notes, meta)
          values (${ulid()}, ${c.businessId}, 'stock_adjustment', 'final', ${docNo}, ${at.toISOString()}, ${at.toISOString()}, ${locationId}, ${c.userId},
            ${`Merged "${from.name}" into "${into.name}"`}, ${JSON.stringify({ kind: "merge", fromProductId: fromId, intoProductId: intoId })}::jsonb) returning id`);
        d = { id: Number(row!.id), n: 1 };
        docs.set(locationId, d);
      }
      return d;
    };
    const line = async (d: { id: number; n: number }, productId: number, variationId: number, qty: Decimal, cost: string, extra: { lot?: string | null; expiry?: string | null } = {}) => {
      const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity, unit_price_exc, unit_price_inc, line_total, lot_number, expiry_date)
        values (${d.id}, ${d.n++}, ${productId}, ${variationId}, ${qty.toString()}, ${cost}, ${cost}, ${qty.abs().mul(cost).toDecimalPlaces(4).toString()}, ${extra.lot ?? null}, ${extra.expiry ?? null}) returning id`);
      return Number(l!.id);
    };
    const common = (locationId: number, documentId: number, documentLineId: number) => ({ businessId: c.businessId, locationId, documentId, documentLineId, movedAt: at, createdBy: c.userId });
    for (const [b, a] of pairs) {
      if (!b.own || !a.own) continue; // a variant on its main item's stock holds none of its own
      const levels = await tx.execute<{ location_id: number }>(sql`select location_id from stock_levels where variation_id = ${b.id} and qty_on_hand <> 0`);
      for (const { location_id } of levels) {
        const loc = Number(location_id);
        const d = await docFor(loc);
        // batch by batch, each at its own cost and lot
        const layers = await tx.execute<{ id: number; qty_remaining: string; unit_cost: string; lot_number: string | null; expiry_date: string | null }>(sql`
          select id, qty_remaining, unit_cost, lot_number, expiry_date::text as expiry_date from stock_layers
          where variation_id = ${b.id} and location_id = ${loc} and qty_remaining > 0 and not not_resalable order by received_at, id`);
        for (const l of layers) {
          const q = new Decimal(l.qty_remaining);
          const out = await line(d, fromId, b.id, q.neg(), l.unit_cost);
          await issueStock(tx, { ...common(loc, d.id, out), variationId: b.id, productId: fromId, type: "adjustment_out", qty: q.toString(), layerId: Number(l.id) });
          const inn = await line(d, intoId, a.id, q, l.unit_cost, { lot: l.lot_number, expiry: l.expiry_date });
          await receiveStock(tx, { ...common(loc, d.id, inn), variationId: a.id, productId: intoId, type: "adjustment_in", qty: q.toString(), unitCost: l.unit_cost, batch: { lotNumber: l.lot_number, expiryDate: l.expiry_date } });
        }
        // sold below zero: the shortfall moves too (the merged one back to zero, the kept one down by as much)
        const [lv] = await tx.execute<{ q: string }>(sql`select qty_on_hand::text as q from stock_levels where variation_id = ${b.id} and location_id = ${loc}`);
        const short = new Decimal(lv?.q ?? 0);
        if (short.lt(0)) {
          const [lc] = await tx.execute<{ c: string }>(sql`select coalesce((select unit_cost::text from stock_layers where variation_id = ${b.id} order by received_at desc limit 1), (select purchase_price_exc::text from variations where id = ${b.id}), '0') as c`);
          const cost = lc?.c ?? "0";
          const inn = await line(d, fromId, b.id, short.neg(), cost);
          await receiveStock(tx, { ...common(loc, d.id, inn), variationId: b.id, productId: fromId, type: "adjustment_in", qty: short.neg().toString(), unitCost: cost });
          const out = await line(d, intoId, a.id, short, cost);
          await issueStock(tx, { ...common(loc, d.id, out), variationId: a.id, productId: intoId, type: "adjustment_out", qty: short.neg().toString(), allowNegative: true });
        }
      }
    }
    for (const d of docs.values()) {
      await tx.execute(sql`update documents set subtotal = t.v, grand_total = t.v from (select coalesce(sum(line_total) filter (where quantity > 0), 0) as v from document_lines where document_id = ${d.id}) t where id = ${d.id}`);
    }
  }

  // everything else that names the product / its variations now names the kept one
  for (const r of await refsTo(tx, "products")) if (!PRODUCT_HISTORY.has(r.table)) await repoint(tx, r.table, r.col, fromId, intoId);
  const varRefs = (await refsTo(tx, "variations")).filter((r) => !PRODUCT_HISTORY.has(r.table));
  for (const [b, a] of pairs) for (const r of varRefs) await repoint(tx, r.table, r.col, b.id, a.id);

  if (purge) {
    await purgeMerged(tx, fromId, intoId, pairs);
    await logEvent(tx, { businessId: c.businessId, userId: c.userId, entity: "product", entityId: fromId, action: "merged_deleted", changes: { into: intoId, intoName: into.name, name: from.name } });
    return { intoId, deleted: true };
  }
  await tx.execute(sql`update variations set deleted_at = now(), is_active = false where product_id = ${fromId} and deleted_at is null`);
  await tx.execute(sql`update products set deleted_at = now(), is_active = false, updated_at = now() where id = ${fromId}`);
  await logEvent(tx, { businessId: c.businessId, userId: c.userId, entity: "product", entityId: fromId, action: "merged", changes: { into: intoId, intoName: into.name, name: from.name } });
  return { intoId, deleted: false };
}

/**
 * "Merge and delete" (a product with no stock history): after the merge above, the history too (bill lines, batches,
 * kitchen lines) moves to the kept product, so its bills and stock card show everything, and then the merged product and its
 * variations are deleted for good. What still names them only because the kept one already has its own (a price for
 * that price group, a stock row at that location — moved above, now zero) goes with them. Deletes sync like any row.
 */
async function purgeMerged(tx: Tx, fromId: number, intoId: number, pairs: Array<[Var, Var]>) {
  const history = (r: { table: string }) => PRODUCT_HISTORY.has(r.table) && r.table !== "audit_logs" && r.table !== "variations";
  // every reference, synced or local-only (stock levels, batches): a row left naming the product would block the delete
  const pRefs = (await refsTo(tx, "products", true)).filter((r) => r.table !== "products");
  const vRefs = (await refsTo(tx, "variations", true)).filter((r) => r.table !== "audit_logs");
  for (const r of pRefs.filter(history)) await repoint(tx, r.table, r.col, fromId, intoId);
  for (const [b, a] of pairs) for (const r of vRefs.filter(history)) await repoint(tx, r.table, r.col, b.id, a.id);
  const fromVars = (await tx.execute<{ id: number }>(sql`select id from variations where product_id = ${fromId}`)).map((v) => Math.trunc(Number(v.id)));
  // the rest moves too; what can't (unique clash: the kept one has its own price / stock row …) is deleted — never
  // history: a history row that couldn't move makes the final delete fail, and the whole merge rolls back
  for (const r of pRefs.filter((x) => !history(x) && x.table !== "variations")) {
    await repoint(tx, r.table, r.col, fromId, intoId);
    await tx.execute(sql.raw(`delete from ${qi(r.table)} where ${qi(r.col)} = ${Math.trunc(fromId)}`));
  }
  for (const r of vRefs.filter((x) => !history(x) && x.table !== "variations")) {
    for (const [b, a] of pairs) await repoint(tx, r.table, r.col, b.id, a.id);
    if (fromVars.length) await tx.execute(sql.raw(`delete from ${qi(r.table)} where ${qi(r.col)} in (${fromVars.join(",")})`));
  }
  await tx.execute(sql`delete from variations where product_id = ${fromId}`);
  await tx.execute(sql`delete from products where id = ${fromId}`);
}

/**
 * Merge customer `fromId` into `intoId`: bills, payments, addresses, rounds … are re-pointed, ledger entries naming
 * the merged customer (contact:<id>…) now name the kept one, the opening balances add up, and the merged customer is
 * soft-deleted — so the kept customer's balance and statement are the two together.
 * Bills made on another PC are re-pointed too (the one change to another node's bill that is allowed — app.merging).
 */
export async function mergeCustomersTx(tx: Tx, c: Ctx, intoId: number, fromId: number) {
  if (intoId === fromId) throw new AppError("Pick two different customers");
  const cs = await tx.execute<{ id: number; display_name: string; opening_balance: string; opening_balance_type: string; is_default: boolean }>(sql`
    select id, display_name, opening_balance, opening_balance_type, is_default from contacts where id in (${intoId}, ${fromId}) and business_id = ${c.businessId} and deleted_at is null for update`);
  const into = cs.find((x) => Number(x.id) === intoId), from = cs.find((x) => Number(x.id) === fromId);
  if (!into || !from) throw new AppError("One of the customers is gone — refresh the list");
  if (from.is_default) throw new AppError("The walk-in customer can't be merged into another one");
  // modules/investments.md: an investor profile follows the kept customer, but two profiles can't become one
  const [inv] = await tx.execute<{ n: number }>(sql`select count(*)::int as n from investors where business_id = ${c.businessId} and contact_id in (${intoId}, ${fromId})`);
  if (Number(inv?.n ?? 0) > 1) throw new AppError("Both customers are investors — two investor profiles can't be merged into one");

  await tx.execute(sql`select set_config('app.merging', 'on', true)`);
  for (const r of await refsTo(tx, "contacts")) await repoint(tx, r.table, r.col, fromId, intoId);
  // ledger keys: "contact:<from>" and "contact:<from>:…" → the kept customer
  const was = `contact:${fromId}`, now = `contact:${intoId}`;
  const swap = (col: string) => sql.raw(`case when ${col} = '${was}' then '${now}' when ${col} like '${was}:%' then '${now}' || substr(${col}, ${was.length + 1}) else ${col} end`);
  await tx.execute(sql`update payments set ledger_key = ${swap("ledger_key")} where business_id = ${c.businessId} and (ledger_key = ${was} or ledger_key like ${was + ":%"})`);
  await tx.execute(sql`update journal_lines set dr_key = ${swap("dr_key")}, cr_key = ${swap("cr_key")}
    where journal_id in (select id from journals where business_id = ${c.businessId}) and (dr_key = ${was} or dr_key like ${was + ":%"} or cr_key = ${was} or cr_key like ${was + ":%"})`);
  await tx.execute(sql`select set_config('app.merging', '', true)`);

  // opening balances add up (receivable +, payable −)
  const signed = (x: typeof into) => new Decimal(x.opening_balance ?? 0).mul(x.opening_balance_type === "payable" ? -1 : 1);
  const total = signed(into).plus(signed(from));
  await tx.execute(sql`update contacts set opening_balance = ${total.abs().toString()}, opening_balance_type = ${total.lt(0) ? "payable" : "receivable"}, updated_at = now() where id = ${intoId}`);
  await tx.execute(sql`update contacts set deleted_at = now(), is_active = false, opening_balance = 0, updated_at = now() where id = ${fromId}`);
  await logEvent(tx, { businessId: c.businessId, userId: c.userId, entity: "contact", entityId: fromId, action: "merged", changes: { into: intoId, intoName: into.display_name, name: from.display_name } });
  return { intoId };
}

// ---------- rows sync couldn't apply ----------

export type SyncIssue = { id: number; tbl: string; uid: string; from: string; error: string; kind: string; at: string; name: string | null; resolved: boolean };

/**
 * sync_conflicts of this business: rows refused (to try again / dismiss), SKUs / codes changed on arrival (open until
 * looked at) and the recent "taken as the same" (for the record). The table has no business column — on a database
 * holding several businesses, a row is this business's when it names it.
 */
export async function syncIssues(tx: Tx, businessId: number): Promise<SyncIssue[]> {
  const rows = await tx.execute<{ id: number; tbl: string; uid: string; from_node: string; error: string; kind: string; at: string; name: string | null; resolved: boolean }>(sql`
    select c.id, c.tbl, c.uid::text as uid, c.from_node, c.error, c.kind, c.at::text as at, c.resolved_at is not null as resolved,
      coalesce(c.row->>'name', c.row->>'display_name', c.row->>'doc_no', c.row->>'short_name', c.row->>'code') as name
    from sync_conflicts c
    where (c.resolved_at is null or (c.kind = 'merged' and c.at > now() - interval '30 days'))
      and ${ofBusiness(businessId)}
    order by c.resolved_at is not null, c.at desc limit 500`);
  return rows.map((r) => ({ id: Number(r.id), tbl: r.tbl, uid: r.uid, from: r.from_node, error: r.error, kind: r.kind, at: r.at, name: r.name, resolved: r.resolved }));
}

const ofBusiness = (businessId: number) =>
  sql`(c.row->>'business_id' = (select uid::text from businesses where id = ${businessId}) or not exists (select 1 from businesses where id <> ${businessId}))`;

/** Try again: the refused row goes back to the inbox and is applied with the next sync (e.g. after fixing what it broke). */
export async function retrySyncIssue(tx: Tx, businessId: number, id: number) {
  const [c] = await tx.execute<{ kind: string }>(sql`select kind from sync_conflicts c where id = ${id} and resolved_at is null and ${ofBusiness(businessId)}`);
  if (!c) throw new AppError("Already dealt with — refresh the list");
  if (c.kind === "rejected") {
    await tx.execute(sql`insert into sync_inbox (tbl, uid, from_node, row, business_id) select tbl, uid, from_node, row, ${businessId} from sync_conflicts where id = ${id} and row is not null
      on conflict (tbl, uid) do update set row = excluded.row, business_id = excluded.business_id, received_at = now()`);
  }
  await tx.execute(sql`update sync_conflicts set resolved_at = now() where id = ${id}`);
}

/** Dismiss / Keep this: the row stays as it is here. */
export async function dismissSyncIssue(tx: Tx, businessId: number, id: number) {
  await tx.execute(sql`update sync_conflicts c set resolved_at = now() where id = ${id} and resolved_at is null and ${ofBusiness(businessId)}`);
}
