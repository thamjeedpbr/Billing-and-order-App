"use server";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { can, requireSession, type Session } from "@/lib/auth/session";
import type { LookupOption, LookupPage, LookupParams, LookupSource } from "@/lib/lookups";
import { repairScopeSql } from "./repair";

/**
 * Server side of `<AsyncSelect>` (components/ui/AsyncSelect.tsx): one searchable, paginated option list per source.
 * Every source is business-scoped and gated by its own permissions (any one of them); it returns only what a picker
 * shows — id, label, a hint line and a tag — never whole rows. Add a source here and in `LookupSource` to reuse the picker.
 */

const PAGE = 20;
const esc = (q: string) => q.replace(/[\\%_]/g, (c) => `\\${c}`);
const like = (q: string) => `%${esc(q)}%`;

type Def = {
  perms: string[];
  query: (session: Session, q: string, params: LookupParams, limit: number, offset: number) => SQL;
  /** Option by id, for an initial value the page did not resolve itself. */
  byId: (session: Session, id: number) => SQL;
};

const CONTACT_COLS = sql`c.id, c.display_name as label,
  nullif(concat_ws(' · ', nullif(c.mobile, ''), c.code, nullif(c.business_name, c.display_name)), '') as hint,
  case c.kind when 'supplier' then 'Supplier' when 'customer' then 'Customer' else 'Customer & supplier' end as tag`;

/** a raw product a cut / prepared item can draw its stock from (products.ts stockFromVariationId) */
const STOCK_SOURCE_COLS = sql`v.id, p.name || case when v.name <> 'DEFAULT' then ' - ' || v.name else '' end || coalesce(' (' || u.short_name || ')', '') as label, p.sku as hint, null as tag`;
const STOCK_SOURCE_FROM = sql`variations v join products p on p.id = v.product_id left join units u on u.id = p.unit_id`;

const SOURCES: Record<LookupSource, Def> = {
  // the repair list's customer filter: customers who have jobs this user can see
  repairCustomers: {
    perms: ["repair.view_own", "repair.view_all", "repair.view_assigned_only", "repair.create"],
    query: (session, q, _p, limit, offset) => sql`
      select ${CONTACT_COLS} from contacts c
      where c.business_id = ${session.business!.id} and c.deleted_at is null
        and exists (select 1 from repair_jobs j where j.contact_id = c.id and ${repairScopeSql(session)} and not j.is_internal)
        ${q ? sql`and (c.display_name ilike ${like(q)} or c.mobile ilike ${like(q)} or c.code ilike ${like(q)})` : sql``}
      order by c.display_name, c.id limit ${limit} offset ${offset}`,
    byId: (session, id) => sql`select ${CONTACT_COLS} from contacts c where c.business_id = ${session.business!.id} and c.id = ${id}`,
  },
  stockSources: {
    perms: ["product.create", "product.update"],
    query: (session, q, p, limit, offset) => sql`
      select ${STOCK_SOURCE_COLS} from ${STOCK_SOURCE_FROM}
      where v.business_id = ${session.business!.id} and v.deleted_at is null and p.deleted_at is null and p.manage_stock and p.stock_from_variation_id is null
        ${p.exceptProductId ? sql`and p.id <> ${Number(p.exceptProductId)}` : sql``}
        ${q ? sql`and (p.name ilike ${like(q)} or p.name_ar ilike ${like(q)} or p.sku ilike ${like(q)} or v.sku ilike ${like(q)} or v.name ilike ${like(q)})` : sql``}
      order by p.name, v.id limit ${limit} offset ${offset}`,
    byId: (session, id) => sql`select ${STOCK_SOURCE_COLS} from ${STOCK_SOURCE_FROM} where v.business_id = ${session.business!.id} and v.id = ${id}`,
  },
  // a banner's "opens a product": products listed in the online store, by the name the shop front shows
  storeProducts: {
    perms: ["ecommerce.banners", "ecommerce.view"],
    query: (session, q, _p, limit, offset) => sql`
      select p.id, coalesce(l.title, p.name) as label, p.sku as hint, null as tag
      from ecom_product_listings l join products p on p.id = l.product_id
      where l.business_id = ${session.business!.id} and p.deleted_at is null
        ${q ? sql`and (coalesce(l.title, p.name) ilike ${like(q)} or p.name ilike ${like(q)} or p.sku ilike ${like(q)})` : sql``}
      order by 2, p.id limit ${limit} offset ${offset}`,
    byId: (session, id) => sql`select p.id, coalesce(l.title, p.name) as label, p.sku as hint, null as tag from ecom_product_listings l join products p on p.id = l.product_id where l.business_id = ${session.business!.id} and p.id = ${id}`,
  },
  // a rental add-on's "goes with": rentable products
  rentalProducts: {
    perms: ["rental.addons.manage", "rental.items.manage"],
    query: (session, q, _p, limit, offset) => sql`
      select p.id, p.name as label, p.sku as hint, null as tag from products p
      where p.business_id = ${session.business!.id} and p.deleted_at is null and p.is_rentable
        ${q ? sql`and (p.name ilike ${like(q)} or p.sku ilike ${like(q)})` : sql``}
      order by p.name, p.id limit ${limit} offset ${offset}`,
    byId: (session, id) => sql`select p.id, p.name as label, p.sku as hint, null as tag from products p where p.business_id = ${session.business!.id} and p.id = ${id}`,
  },
  contacts: {
    perms: ["contact.customer.view_all", "contact.customer.view_own", "contact.supplier.view_all", "contact.supplier.view_own", "expense.create", "expense.update", "expense.view_all", "expense.view_own", "sale.create", "purchase.create", "pos.access"],
    query: (session, q, p, limit, offset) => {
      const kind = p.kind === "supplier" ? sql`and c.kind in ('supplier', 'both')` : p.kind === "customer" ? sql`and c.kind in ('customer', 'both')` : sql``;
      const search = q ? sql`and (c.display_name ilike ${like(q)} or c.mobile ilike ${like(q)} or c.code ilike ${like(q)} or c.business_name ilike ${like(q)})` : sql``;
      return sql`select ${CONTACT_COLS} from contacts c
        where c.business_id = ${session.business!.id} and c.deleted_at is null and c.is_active and not c.is_default ${kind} ${search}
        order by ${q ? sql`(c.display_name ilike ${`${esc(q)}%`}) desc,` : sql``} c.display_name, c.id limit ${limit} offset ${offset}`;
    },
    byId: (session, id) => sql`select ${CONTACT_COLS} from contacts c where c.business_id = ${session.business!.id} and c.id = ${id}`,
  },
  users: {
    perms: ["user.view", "expense.create", "expense.update", "expense.view_all", "report.sales", "report.expenses"],
    query: (session, q, _p, limit, offset) => sql`
      select u.id, u.first_name || coalesce(' ' || u.last_name, '') as label, nullif(concat_ws(' · ', u.username, u.mobile), '') as hint, null as tag
      from users u where u.business_id = ${session.business!.id} and u.deleted_at is null and u.is_active and not u.is_super_admin
        ${q ? sql`and (u.first_name || coalesce(' ' || u.last_name, '') ilike ${like(q)} or u.username ilike ${like(q)} or u.mobile ilike ${like(q)})` : sql``}
      order by 2, u.id limit ${limit} offset ${offset}`,
    byId: (session, id) => sql`select u.id, u.first_name || coalesce(' ' || u.last_name, '') as label, u.username as hint, null as tag from users u where u.business_id = ${session.business!.id} and u.id = ${id}`,
  },
  expenseCategories: {
    perms: ["expense.create", "expense.update", "expense.view_all", "expense.view_own", "expense.categories.manage"],
    query: (session, q, _p, limit, offset) => sql`
      select e.id, e.name as label, null as hint, null as tag from expense_categories e
      where e.business_id = ${session.business!.id} and e.deleted_at is null and e.is_active ${q ? sql`and e.name ilike ${like(q)}` : sql``}
      order by e.name, e.id limit ${limit} offset ${offset}`,
    byId: (session, id) => sql`select e.id, e.name as label, null as hint, null as tag from expense_categories e where e.business_id = ${session.business!.id} and e.id = ${id}`,
  },
};

async function allowed(source: LookupSource) {
  const session = await requireSession();
  const def = SOURCES[source];
  if (!def || !def.perms.some((k) => can(session, k))) return null;
  return { session, def };
}

/** One page of options. `hasMore` asks the picker to fetch the next page when the list is scrolled to the end. */
export async function lookup(source: LookupSource, q: string, page: number, params: LookupParams = {}): Promise<LookupPage> {
  const ok = await allowed(source);
  if (!ok) return { rows: [], hasMore: false };
  const p = Math.max(1, Math.min(500, Math.floor(page) || 1));
  const db = await getDb();
  const rows = await db.execute<LookupOption>(ok.def.query(ok.session, String(q ?? "").trim().slice(0, 80), params, PAGE + 1, (p - 1) * PAGE));
  const list = [...rows].map((r) => ({ id: Number(r.id), label: String(r.label), hint: r.hint ?? null, tag: r.tag ?? null }));
  return { rows: list.slice(0, PAGE), hasMore: list.length > PAGE };
}

/** Label for a saved id (e.g. a filter in the URL) — server pages call this so the picker renders filled in. */
export async function lookupOne(source: LookupSource, id: number | null | undefined): Promise<LookupOption | null> {
  if (!id) return null;
  const ok = await allowed(source);
  if (!ok) return null;
  const db = await getDb();
  const [r] = await db.execute<LookupOption>(ok.def.byId(ok.session, id));
  return r ? { id: Number(r.id), label: String(r.label), hint: r.hint ?? null, tag: r.tag ?? null } : null;
}
