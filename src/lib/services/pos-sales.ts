import "server-only";
import { and, desc, eq, ilike, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { lineDiscountInc } from "./documents";
import { can, type Session } from "@/lib/auth/session";
import { inMyLocations } from "@/lib/auth/locations";
import { dayStartOf, shopDay } from "@/lib/dates";
import { inShopDays } from "@/lib/shop-day";
import { finalBillEditState } from "./bill-edit-state";
import { fixablePayments } from "./payment-correct";
import { paymentOptions } from "./purchase-options";
import { payChoices } from "@/lib/payments/branch-accounts";
import { getSale } from "./sales";

/** SALES on the POS (docs/43 §3.4): this counter's bills, latest first. Somebody without "see all bills" gets their own. */
export const canSeePosSales = (session: Session) => can(session, "sale.view_all") || can(session, "sale.view_own");

const PAGE = 40;
export type PosSalesQuery = { locationId: number; range: "today" | "yesterday" | "dates" | /** every day: the bills still to be paid */ "all"; /** due = something is still to pay (not paid or part paid) */ pay?: "all" | "paid" | "due"; from?: string | null; to?: string | null; q?: string | null; methodId?: number | null; before?: { at: string; id: number } | null };

export async function posSales(session: Session, v: PosSalesQuery) {
  if (!canSeePosSales(session) || !inMyLocations(session, v.locationId)) throw new AppError("You can't see the bills of this shop");
  const db = await getDb(), b = session.business!, tz = b.timeZone ?? "Asia/Kolkata", h = dayStartOf(b);
  const today = shopDay(new Date(), tz, h), yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  let from = v.range === "today" ? today : v.range === "yesterday" ? yesterday : v.from || today;
  let to = v.range === "dates" ? v.to || from : from;
  if (to < from) [from, to] = [to, from];
  const text = (v.q ?? "").trim().slice(0, 60), like = `%${text.replace(/[\\%_]/g, (x) => `\\${x}`)}%`;
  const where = and(
    eq(s.documents.businessId, b.id), eq(s.documents.locationId, v.locationId), eq(s.documents.type, "sale"), eq(s.documents.status, "final"),
    v.range === "all" ? undefined : inShopDays(sql`${s.documents.docDate}`, from, to, tz, h),
    v.pay === "due" ? sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005` : v.pay === "paid" ? sql`${s.documents.grandTotal} - ${s.documents.paidTotal} <= 0.005` : undefined,
    can(session, "sale.view_all") ? undefined : eq(s.documents.createdBy, session.user.id),
    text ? or(ilike(s.documents.docNo, like), eq(s.documents.tokenNo, text.replace(/^#/, "")), ilike(s.contacts.displayName, like), ilike(s.contacts.mobile, like)) : undefined,
    v.methodId ? sql`exists (select 1 from payment_allocations pa join payments p on p.id = pa.payment_id where pa.document_id = ${s.documents.id} and p.deleted_at is null and not p.is_refund and p.payment_method_id = ${v.methodId})` : undefined,
  );
  const after = v.before ? sql`(${s.documents.docDate}, ${s.documents.id}) < (${v.before.at}::timestamptz, ${v.before.id}::bigint)` : undefined;
  const [rows, [sum]] = await Promise.all([
    db.select({
      id: s.documents.id, docNo: s.documents.docNo, tokenNo: s.documents.tokenNo, at: sql<string>`to_json(${s.documents.docDate})#>>'{}'`,
      total: s.documents.grandTotal, paid: s.documents.paidTotal, customer: sql<string | null>`case when ${s.contacts.isDefault} then null else ${s.contacts.displayName} end`,
      items: sql<string | null>`(select string_agg(coalesce(nullif(dl.description, ''), p.name || case when v.name <> 'DEFAULT' then ' - ' || v.name else '' end) || ' (' || trim_scale(dl.quantity) || ')', ', ' order by dl.line_no)
        from document_lines dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id where dl.document_id = ${s.documents.id})`,
      methods: sql<string | null>`(select string_agg(distinct pm.name, ', ') from payment_allocations pa join payments p on p.id = pa.payment_id and p.deleted_at is null and not p.is_refund join payment_methods pm on pm.id = p.payment_method_id where pa.document_id = ${s.documents.id})`,
      returned: sql<boolean>`exists (select 1 from documents r where r.parent_id = ${s.documents.id} and r.type = 'sale_return' and r.status <> 'cancelled')`,
    }).from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(and(where, after)).orderBy(desc(s.documents.docDate), desc(s.documents.id)).limit(PAGE + 1),
    v.before ? Promise.resolve([null]) : db.select({ n: sql<number>`count(*)::int`, total: sql<string>`coalesce(sum(${s.documents.grandTotal}), 0)::text`, due: sql<string>`coalesce(sum(${s.documents.grandTotal} - ${s.documents.paidTotal}), 0)::text` }).from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(where),
  ]);
  const more = rows.length > PAGE;
  return { rows: rows.slice(0, PAGE), more, count: sum ? Number(sum.n) : null, total: sum?.total ?? null, due: sum?.due ?? null, from, to, dayStart: h, canPay: can(session, "sale.add_payment") };
}

/** One bill beside the list, with only the buttons this person may use (each action checks again when it saves). */
export async function posSale(session: Session, id: number) {
  const sale = canSeePosSales(session) ? await getSale(session, id) : null;
  if (!sale || sale.status !== "final") throw new AppError("This bill is not here any more");
  const db = await getDb();
  const [fixes, edit, pay] = await Promise.all([fixablePayments(db, session, id, "sale"), finalBillEditState(session, id), paymentOptions(session, sale.locationId)]);
  const own = sale.subType === "repair" || sale.subType === "rental"; // edited on their own screens
  return {
    id: sale.id, docNo: sale.docNo, tokenNo: sale.tokenNo, at: new Date(sale.docDate).toISOString(), total: String(sale.grandTotal), paid: String(sale.paidTotal), discount: String(sale.discountAmount),
    customer: sale.customer && !sale.customer.isDefault ? sale.customer.displayName : null, by: sale.createdByName ?? null,
    payer: sale.customer ? { id: sale.customer.id, name: sale.customer.displayName, mobile: sale.customer.mobile ?? "", isDefault: sale.customer.isDefault } : null,
    lines: sale.lines.map((x) => ({ id: x.l.id, name: `${x.productName}${x.variationName !== "DEFAULT" ? ` - ${x.variationName}` : ""}`, qty: String(x.l.quantity), unit: x.unit ?? "", price: String(x.l.unitPriceInc), total: String(x.l.lineTotal), off: lineDiscountInc(x.l)?.off ?? null })),
    payments: sale.payments.map((x) => ({ id: x.p.id, method: x.method ?? "", account: x.account ?? null, amount: String(x.amount), refund: x.p.isRefund, fix: fixes.get(Number(x.p.id)) ?? null })),
    returns: sale.returns.map((r) => ({ id: r.id, docNo: r.docNo, total: String(r.grandTotal) })),
    canPrint: can(session, "sale.print") || can(session, "pos.reprint"),
    canEdit: edit.can && !own,
    canPay: can(session, "sale.add_payment") && Number(sale.grandTotal) - Number(sale.paidTotal) > 0.005,
    canReturn: can(session, "sale.return.create") && sale.subType !== "debit" && sale.lines.some((x) => Number(x.l.quantity) > Number(x.l.quantityReturned)),
    ...payChoices(pay.methods, pay.accounts, sale.locationId),
  };
}
