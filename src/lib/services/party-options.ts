import "server-only";
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { can, type Session } from "@/lib/auth/session";
import { loyaltySettings } from "@/lib/loyalty-config";
import { loyaltyBalances } from "./loyalty";
import { customerBalanceSql } from "./customer-balance";
import type { CustomerOption } from "./sale-options";

/**
 * Customers / suppliers for the bill, purchase and repair pickers, searched on the server so a business with tens of
 * thousands of contacts never ships them all to the browser (CustomerPicker `search`).
 *   customer  sale / sale return forms: customers and "both", walk-in included, each with its account balance
 *   repair    repair jobs: the same without walk-in and the business's own-shop contact
 *   supplier  purchases: suppliers and "both", no balance (the purchase form fetches it once one is picked)
 */
export type PartyKind = "customer" | "repair" | "supplier";

export const PARTY_PAGE = 30;
const digits = (v: string) => v.replace(/\D/g, "");

function partyWhere(session: Session, kind: PartyKind): SQL {
  const c = s.contacts;
  const conds = [eq(c.businessId, session.business!.id), isNull(c.deletedAt), eq(c.isActive, true)];
  if (kind === "supplier") conds.push(or(eq(c.kind, "supplier"), eq(c.kind, "both"))!, eq(c.isDefault, false));
  else conds.push(or(eq(c.kind, "customer"), eq(c.kind, "both"))!);
  if (kind === "repair") conds.push(eq(c.isDefault, false), sql`coalesce(${c.code}, '') <> 'OWN-SHOP'`);
  return and(...conds)!;
}

/**
 * Name, mobile or code contains the term (% and _ typed are plain characters); a run of 3+ digits also matches the
 * mobile with its spaces / + / - ignored. Shared with the POS customer search (sales.ts searchCustomersAction).
 */
export function matchTerm(q: string): SQL | undefined {
  const t = q.trim(); if (!t) return undefined;
  const c = s.contacts; const like = `%${t.replace(/[\\%_]/g, (x) => `\\${x}`)}%`; const d = digits(t);
  return or(ilike(c.displayName, like), ilike(c.mobile, like), ilike(c.code, like),
    d.length >= 3 ? sql`regexp_replace(coalesce(${c.mobile}, ''), '\\D', '', 'g') like ${`%${d}%`}` : undefined)!;
}

/**
 * Up to `limit` matches for `q` (walk-in first, then by name), plus the contacts in `ids` whatever they are called —
 * the one already on the bill must always show. `limit: 0` returns just those. Balances are worked out only for the
 * rows returned.
 */
export async function partyOptions(session: Session, kind: PartyKind, opts: { q?: string; ids?: Array<number | null | undefined>; limit?: number } = {}): Promise<CustomerOption[]> {
  const db = await getDb(); const c = s.contacts;
  const where = partyWhere(session, kind);
  const limit = Math.min(Math.max(opts.limit ?? PARTY_PAGE, 0), 100);
  const extra = [...new Set((opts.ids ?? []).filter((n): n is number => Number.isInteger(n) && (n as number) > 0))];
  const [found, pinned] = await Promise.all([
    limit ? db.select({ id: c.id }).from(c).where(and(where, matchTerm(opts.q ?? ""))).orderBy(desc(c.isDefault), asc(c.displayName), asc(c.id)).limit(limit) : Promise.resolve([]),
    extra.length ? db.select({ id: c.id }).from(c).where(and(eq(c.businessId, session.business!.id), inArray(c.id, extra))) : Promise.resolve([]),
  ]);
  const ids = [...new Set([...found.map((r) => r.id), ...pinned.map((r) => r.id)])];
  if (!ids.length) return [];
  const rows = await db.select({
    id: c.id, name: c.displayName, mobile: c.mobile, isDefault: c.isDefault, creditLimit: c.creditLimit,
    priceGroupId: sql<number | null>`coalesce(${c.priceGroupId}, (select cg.price_group_id from customer_groups cg where cg.id = ${c.customerGroupId}))`,
    // = statement balance; negative = advance (suppliers: the purchase form asks for it once one is picked)
    due: kind === "supplier" ? sql<string>`'0'` : sql<string>`case when ${c.isDefault} then '0' else round(${customerBalanceSql(c.id)}, 2)::text end`,
  }).from(c).where(inArray(c.id, ids));
  const order = new Map(ids.map((id, i) => [id, i]));
  // a repair customer's points, as the POS shows them (modules/loyalty.md §10)
  const points = kind === "repair" && can(session, "loyalty.view") ? await loyaltyBalances(db, session.business!.id, ids) : null;
  const pointsMin = points ? loyaltySettings(session.business!.settings as Record<string, unknown>).minRedeem : null;
  return rows.sort((a, b) => order.get(a.id)! - order.get(b.id)!).map((r) => ({ ...r, priceGroupId: r.priceGroupId == null ? null : Number(r.priceGroupId),
    ...(points && !r.isDefault ? { points: points.get(r.id) ?? "0", pointsMin } : {}) }));
}
