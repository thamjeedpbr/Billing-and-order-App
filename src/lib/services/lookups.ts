"use server";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { can, requireSession, type Session } from "@/lib/auth/session";
import type { LookupOption, LookupPage, LookupParams, LookupSource } from "@/lib/lookups";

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

const SOURCES: Record<LookupSource, Def> = {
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
