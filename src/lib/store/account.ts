import "server-only";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import { customerBalanceSql } from "@/lib/services/customer-balance";
import { contactLedger } from "@/lib/services/ledger";
import { publicUpi } from "@/lib/services/public-docs";
import { PUBLIC_TOKEN_RE } from "@/lib/db/tenant";
import { localDay } from "@/lib/dates";
import { StoreApiError, type StoreCtx } from "./api";
import { requireCustomer } from "./customers";
import { storePayAccount } from "./pay";

/**
 * docs/27 §7c — the customer's account with the shop, only after the WhatsApp code: what is due, their bills (online
 * and at the counter), payments and the statement. The figures are the ERP's own (customerBalanceSql = the
 * statement's closing balance, contactLedger = Customers › Statement). Never: drafts, staff notes, cancel reasons,
 * costs, the credit limit.
 */

const PAGE = 20;
const money = (v: Decimal.Value, dp: number) => new Decimal(v).toFixed(dp);
const DUE_EPS = new Decimal("0.005");

function gate(ctx: StoreCtx, what: "bills" | "statement") {
  const on = what === "bills" ? ctx.settings.accountBills : ctx.settings.accountStatement;
  if (!on) throw new StoreApiError(404, "NOT_FOUND", what === "bills" ? "This shop doesn't show bills online." : "This shop doesn't show payments or the statement online.");
}

/** upi://pay for an amount, when the shop collects on UPI and shows the button (INR only). */
async function upiLinkFor(ctx: StoreCtx, amount: Decimal, note: string): Promise<string | null> {
  if (!ctx.settings.accountUpi || ctx.business.currencyCode !== "INR" || amount.lte(DUE_EPS)) return null;
  const upi = await publicUpi(ctx.businessId);
  if (!upi) return null;
  const name = ctx.settings.name || ctx.business.name;
  return `upi://pay?${new URLSearchParams({ pa: upi, pn: name, am: amount.toFixed(2), cu: "INR", tn: note.slice(0, 50) })}`;
}

/** Bills can be paid online here: Razorpay connected for this key's mode and "Pay bills online" on. */
async function payOnlineOn(ctx: StoreCtx) {
  const a = await storePayAccount(ctx);
  return !!a && a.onBills;
}

const pageOf = (ctx: StoreCtx) => Math.max(1, Math.min(1000, Number(ctx.url.searchParams.get("page")) || 1));
const iso = (v: Date | string) => new Date(v).toISOString();

/** GET /me/account — the "To pay" card. */
export async function getAccount(ctx: StoreCtx, req: Request) {
  gate(ctx, "bills");
  const me = await requireCustomer(ctx, req);
  const db = await getDb();
  const dp = ctx.business.currencyPrecision;
  const [r] = await db.execute<{ balance: string; open: number; oldest: Date | null; last_amount: string | null; last_at: Date | null; last_method: string | null }>(sql`
    select ${customerBalanceSql(me.contactId)}::text as balance,
      (select count(*)::int from documents d where d.business_id = ${ctx.businessId} and d.contact_id = ${me.contactId} and d.type = 'sale' and d.status = 'final' and d.grand_total - d.paid_total > 0.005) as open,
      (select min(d.doc_date) from documents d where d.business_id = ${ctx.businessId} and d.contact_id = ${me.contactId} and d.type = 'sale' and d.status = 'final' and d.grand_total - d.paid_total > 0.005) as oldest,
      lp.amount::text as last_amount, lp.paid_at as last_at, lp.method as last_method
    from (select 1) one left join lateral (
      select p.amount, p.paid_at, pm.name as method from payments p join payment_methods pm on pm.id = p.payment_method_id
      where p.business_id = ${ctx.businessId} and p.contact_id = ${me.contactId} and p.deleted_at is null and p.direction = 'in' and not p.is_refund
        and not exists (select 1 from payment_allocations ea join documents ed on ed.id = ea.document_id where ea.payment_id = p.id and ed.type = 'expense')
      order by p.paid_at desc, p.id desc limit 1) lp on true`);
  const bal = new Decimal(r?.balance ?? 0);
  const toPay = Decimal.max(bal, 0);
  return {
    toPay: money(toPay, dp),
    // an advance the shop holds shows only when the shop turns it on; else it is just a balance of 0 to pay
    advance: ctx.settings.accountAdvance && bal.lt(DUE_EPS.neg()) ? money(bal.neg(), dp) : null,
    openBills: Number(r?.open ?? 0),
    oldestOpenOn: r?.oldest ? localDay(new Date(r.oldest), ctx.business.timeZone) : null,
    lastPayment: r?.last_at ? { amount: money(r.last_amount ?? 0, dp), at: iso(r.last_at), method: r.last_method } : null,
    payByUpi: await upiLinkFor(ctx, toPay, `Account - ${ctx.settings.name || ctx.business.name}`),
    // docs/27 §7d: POST /me/account/pay opens Razorpay for the whole amount
    payOnline: toPay.gte(1) && (await payOnlineOn(ctx)),
  };
}

type BillRow = { public_id: string; doc_no: string | null; type: string; doc_date: Date; grand_total: string; paid_total: string; order_no: string | null; against: string | null };

function billOut(r: BillRow, dp: number) {
  const total = new Decimal(r.grand_total);
  const isReturn = r.type === "sale_return";
  const due = isReturn ? new Decimal(0) : Decimal.max(total.minus(r.paid_total), 0);
  return {
    id: r.public_id,
    number: r.doc_no,
    kind: isReturn ? "return" : "bill",
    date: iso(r.doc_date),
    total: money(total, dp),
    paid: isReturn ? null : money(r.paid_total, dp),
    due: isReturn ? null : money(due, dp),
    status: isReturn ? "return" : due.lte(DUE_EPS) ? "paid" : new Decimal(r.paid_total).gt(DUE_EPS) ? "part_paid" : "due",
    // the online order it came from, or null for a bill made at the counter
    onlineOrder: r.order_no,
    against: r.against,
  };
}

const BILL_SELECT = sql`
  select d.public_id, d.doc_no, d.type, d.doc_date, d.grand_total::text, d.paid_total::text,
    (select o.doc_no from documents o where o.parent_id = d.id and o.type = 'sales_order' and o.source = 'web' order by o.id limit 1) as order_no,
    (select p.doc_no from documents p where p.id = d.parent_id and d.type = 'sale_return') as against
  from documents d`;

/** GET /me/bills?status=due&page= — every final bill and return on the customer, newest first. */
export async function listBills(ctx: StoreCtx, req: Request) {
  gate(ctx, "bills");
  const me = await requireCustomer(ctx, req);
  const due = ctx.url.searchParams.get("status") === "due";
  const page = pageOf(ctx);
  const db = await getDb();
  const rows = await db.execute<BillRow>(sql`${BILL_SELECT}
    where d.business_id = ${ctx.businessId} and d.contact_id = ${me.contactId} and d.status = 'final'
      and ${due ? sql`d.type = 'sale' and d.grand_total - d.paid_total > 0.005` : sql`d.type in ('sale', 'sale_return')`}
    order by d.doc_date desc, d.id desc limit ${PAGE + 1} offset ${(page - 1) * PAGE}`);
  return { items: rows.slice(0, PAGE).map((r) => billOut(r, ctx.business.currencyPrecision)), page, hasMore: rows.length > PAGE };
}

/** GET /me/bills/{id} — one of the customer's bills (or returns) by its id, with its lines and payments. */
export async function getBill(ctx: StoreCtx, req: Request, publicId: string) {
  gate(ctx, "bills");
  const me = await requireCustomer(ctx, req);
  if (!PUBLIC_TOKEN_RE.test(publicId)) throw new StoreApiError(404, "NOT_FOUND", "No such bill.");
  const db = await getDb();
  const dp = ctx.business.currencyPrecision;
  const [r] = await db.execute<BillRow & { id: number; round_off: string; tax_amount: string; shipping_charges: string; discount_amount: string }>(sql`
    select x.*, d.id, d.round_off::text, d.tax_amount::text, d.shipping_charges::text, d.discount_amount::text from (${BILL_SELECT}
      where d.public_id = ${publicId} and d.business_id = ${ctx.businessId} and d.contact_id = ${me.contactId} and d.type in ('sale', 'sale_return') and d.status = 'final') x
    join documents d on d.public_id = x.public_id`);
  if (!r) throw new StoreApiError(404, "NOT_FOUND", "No such bill.");
  const [lines, pays] = await Promise.all([
    db.execute<{ name: string; variation: string | null; unit: string | null; quantity: string; unit_price: string; line_total: string }>(sql`
      select coalesce(nullif(dl.description, ''), p.name) as name, case when coalesce(dl.description, '') = '' and v.name <> 'DEFAULT' then v.name end as variation,
             coalesce(lu.short_name, pu.short_name) as unit, dl.quantity::text, dl.unit_price_inc::text as unit_price, dl.line_total::text
        from document_lines dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id
        left join units lu on lu.id = dl.unit_id left join units pu on pu.id = p.unit_id
       where dl.document_id = ${r.id} order by dl.line_no`),
    db.execute<{ amount: string; paid_at: Date; method: string | null }>(sql`
      select pa.amount::text, p.paid_at, pm.name as method from payment_allocations pa
        join payments p on p.id = pa.payment_id and p.deleted_at is null left join payment_methods pm on pm.id = p.payment_method_id
       where pa.document_id = ${r.id} order by p.paid_at, p.id`),
  ]);
  const out = billOut(r, dp);
  return {
    ...out,
    items: lines.map((l) => ({ title: l.name, variation: l.variation, unit: l.unit, quantity: new Decimal(l.quantity).toString(), unitPrice: money(l.unit_price, dp), lineTotal: money(l.line_total, dp) })),
    discount: new Decimal(r.discount_amount).gt(0) ? money(r.discount_amount, dp) : null,
    deliveryCharge: new Decimal(r.shipping_charges).gt(0) ? money(r.shipping_charges, dp) : null,
    roundOff: new Decimal(r.round_off).isZero() ? null : money(r.round_off, dp),
    taxIncluded: money(r.tax_amount, dp),
    payments: pays.map((p) => ({ amount: money(p.amount, dp), at: iso(p.paid_at), method: p.method })),
    // the shop's printable bill (a public page by this same unguessable id); returns have none
    printUrl: out.kind === "bill" ? `${ctx.base}/i/${encodeURIComponent(r.public_id)}` : null,
    payByUpi: out.due ? await upiLinkFor(ctx, new Decimal(out.due), `${r.doc_no ?? "Bill"} - ${ctx.settings.name || ctx.business.name}`) : null,
    payOnline: !!out.due && new Decimal(out.due).gte(1) && (await payOnlineOn(ctx)),
  };
}

/** GET /me/payments?page= — money the shop received from the customer and paid back, newest first. */
export async function listPayments(ctx: StoreCtx, req: Request) {
  gate(ctx, "statement");
  const me = await requireCustomer(ctx, req);
  const page = pageOf(ctx);
  const db = await getDb();
  const dp = ctx.business.currencyPrecision;
  const rows = await db.execute<{ id: number; amount: string; paid_at: Date; method: string | null; reference_no: string | null; direction: string; is_refund: boolean; is_change_return: boolean; bills: string[] | null }>(sql`
    select p.id, p.amount::text, p.paid_at, pm.name as method, p.reference_no, p.direction, p.is_refund, p.is_change_return,
      (select array_agg(d.doc_no order by d.id) from payment_allocations pa join documents d on d.id = pa.document_id where pa.payment_id = p.id and d.doc_no is not null) as bills
    from payments p left join payment_methods pm on pm.id = p.payment_method_id
    where p.business_id = ${ctx.businessId} and p.contact_id = ${me.contactId} and p.deleted_at is null
      and not exists (select 1 from payment_allocations ea join documents ed on ed.id = ea.document_id where ea.payment_id = p.id and ed.type = 'expense')
    order by p.paid_at desc, p.id desc limit ${PAGE + 1} offset ${(page - 1) * PAGE}`);
  return {
    items: rows.slice(0, PAGE).map((p) => ({
      id: Number(p.id),
      kind: p.direction === "in" && !p.is_refund ? "received" : p.is_change_return ? "change" : "paid_back",
      amount: money(p.amount, dp),
      at: iso(p.paid_at),
      method: p.method,
      reference: p.reference_no,
      bills: p.bills ?? [],
    })),
    page, hasMore: rows.length > PAGE,
  };
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const KIND: Record<string, string> = { sale: "bill", sale_return: "return", payment: "payment", refund: "refund", journal: "adjustment" };

const STATEMENT_PAGE = 100;
/**
 * GET /me/statement?from=&to=&page= — the statement (Customers › Statement's figures), last 3 months unless asked.
 * 100 entries a page, page 1 = the latest; within a page oldest first with the running balance. Opening, closing,
 * billed and paid are the whole period's; `hasMore` = older entries on the next page.
 */
export async function getStatement(ctx: StoreCtx, req: Request) {
  gate(ctx, "statement");
  const me = await requireCustomer(ctx, req);
  const q = ctx.url.searchParams;
  const today = localDay(new Date(), ctx.business.timeZone);
  const back = (m: number) => { const d = new Date(`${today}T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() - m); d.setUTCDate(1); return d.toISOString().slice(0, 10); };
  const from = q.get("from") || back(2);
  const to = q.get("to") || today;
  if (!DAY_RE.test(from)) throw new StoreApiError(400, "BAD_PARAMETER", "from is a day like 2026-09-01.", "from");
  if (!DAY_RE.test(to) || to < from) throw new StoreApiError(400, "BAD_PARAMETER", "to is a day like 2026-11-30, not before from.", "to");
  const db = await getDb();
  const page = pageOf(ctx);
  const l = await contactLedger(db, me.contactId, "customer", { from, to, page: { page, size: STATEMENT_PAGE } });
  const dp = ctx.business.currencyPrecision;
  const m = (v: string) => (v ? money(v, dp) : null);
  return {
    from, to,
    opening: money(l.opening, dp),
    closing: money(l.closing, dp),
    billed: money(l.debit, dp),
    paid: money(l.credit, dp),
    page, pageSize: STATEMENT_PAGE, total: l.total, hasMore: page * STATEMENT_PAGE < l.total,
    rows: l.rows.map((r) => ({
      at: r.at,
      kind: KIND[r.kind] ?? "adjustment",
      ref: r.ref,
      method: r.paymentId != null ? r.method ?? null : null,
      billed: m(r.debit),
      paid: m(r.credit),
      balance: money(r.balance, dp),
    })),
  };
}

/** The bill an online order became, for its signed-in owner (GET /orders, GET /orders/{id}). */
export function orderBillOut(ctx: StoreCtx, b: { public_id: string; doc_no: string | null; grand_total: string; paid_total: string } | null | undefined) {
  if (!b || !ctx.settings.accountBills) return null;
  const dp = ctx.business.currencyPrecision;
  const due = Decimal.max(new Decimal(b.grand_total).minus(b.paid_total), 0);
  return { id: b.public_id, number: b.doc_no, total: money(b.grand_total, dp), paid: money(b.paid_total, dp), due: money(due, dp) };
}
