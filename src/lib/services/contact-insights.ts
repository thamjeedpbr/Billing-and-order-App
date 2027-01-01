import "server-only";
import { and, eq, sql, type SQLWrapper } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { assertServerSession, type Session } from "@/lib/auth/session";
import { paymentOnSideSql } from "./contact-side";

/**
 * modules/contacts.md — what a contact's page and the lists need beyond the row itself: the live balance, what is
 * overdue, lifetime figures, and the documents / payments / stock behind them. Read-only; the balance uses the same
 * rules as the statement (contactLedger) so every screen agrees with it.
 */

export type Side = "customer" | "supplier";

/**
 * Balance per contact as SQL fragments (positive = they owe us as a customer / we owe them as a supplier):
 * opening ± final documents ∓ payments. Advances (unallocated payments) and unapplied credit notes are in the figure,
 * exactly as on the statement.
 */
/**
 * Journal vouchers on a contact's side (modules/accounting.md §Journal): `contact:<id>:c` / `:s`. For the customer side
 * a debit raises what they owe; for the supplier side a credit raises what we owe.
 */
export function journalSideSql(contactId: SQLWrapper, side: Side) {
  const key = sql`'contact:' || ${contactId} || ${side === "customer" ? ":c" : ":s"}`;
  return sql`coalesce((select sum(case when l.dr_key = ${key} then l.amount else -l.amount end) * ${sql.raw(side === "customer" ? "1" : "-1")}
    from journal_lines l join journals j on j.id = l.journal_id where j.cancelled_at is null and (l.dr_key = ${key} or l.cr_key = ${key})), 0)`;
}

export function balanceSql(side: Side) {
  const docs = side === "customer" ? sql`('sale', 'sale_return')` : sql`('purchase', 'purchase_return')`;
  const billed = side === "customer" ? sql`d.type = 'sale' and d.status = 'final'` : sql`d.type = 'purchase' and d.status in ('received', 'partially_received')`;
  const credited = side === "customer" ? sql`d.type = 'sale_return' and d.status = 'final'` : sql`d.type = 'purchase_return' and d.status = 'final'`;
  // nested sql: a bare column in a select with no join renders unqualified ("id") and binds to the subquery's own table
  const cid = sql`${s.contacts.id}`, ckind = sql`${s.contacts.kind}`;
  const payIn = side === "customer" ? sql`'in'` : sql`'out'`;
  return {
    balance: sql<string>`(
      -- both customer and supplier: the one opening figure sits on the side its type says
      (case when ${s.contacts.openingBalanceType} = ${side === "customer" ? "receivable" : "payable"} then ${s.contacts.openingBalance} when ${s.contacts.kind} = 'both' then 0 else -${s.contacts.openingBalance} end)
      + coalesce((select sum(case when ${billed} then d.grand_total when ${credited} then -d.grand_total else 0 end) from documents d where d.contact_id = ${cid} and d.type in ${docs}), 0)
      -- a refundable deposit only counts for the part set against a bill (held money is not paid towards dues)
      - coalesce((select sum(case when p.purpose = 'deposit' then case when p.direction = ${payIn} and not p.is_refund then coalesce((select sum(da.amount) from payment_allocations da where da.payment_id = p.id), 0) else 0 end
                                  when p.direction = ${payIn} then p.amount else -p.amount end) from payments p where p.contact_id = ${cid} and p.deleted_at is null
          and not exists (select 1 from payment_allocations ea join documents ed on ed.id = ea.document_id where ea.payment_id = p.id and ed.type = 'expense')
          and (${ckind} <> 'both' or ${paymentOnSideSql("p", side)})), 0)
      + ${journalSideSql(sql`${cid}`, side)}
    )`,
    /** oldest document that still has something owed on it — drives "overdue" */
    oldestOpen: sql<string | null>`(select min(d.doc_date)::text from documents d where d.contact_id = ${cid} and ${billed} and d.grand_total - d.paid_total > 0.005)`,
    lastActivity: sql<string | null>`greatest(
      (select max(d.doc_date) from documents d where d.contact_id = ${cid} and d.type in ${docs} and d.status <> 'cancelled'),
      (select max(p.paid_at) from payments p where p.contact_id = ${cid} and p.deleted_at is null))::text`,
  };
}

/** Days after which an open document counts as overdue: the contact's pay term, else 30. */
export const overdueDays = (payTermNumber: number | null, payTermUnit: string | null) =>
  payTermNumber ? (payTermUnit === "months" ? payTermNumber * 30 : payTermNumber) : 30;

export async function contactKpis(session: Session, side: Side) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const b = balanceSql(side);
  // The join is there on purpose: with a single table drizzle writes bare column names, so the balance sub-queries'
  // `d.contact_id = contacts.id` would read `d.contact_id = id` (the bill's own id) and every total came out wrong.
  const per = db.select({ balance: sql<string>`${b.balance}`.as("balance"), oldestOpen: sql<string | null>`${b.oldestOpen}`.as("oldest_open"),
      // overdueDays() in SQL: the pay term in days (months count 30), else 30
      days: sql<number>`case when coalesce(${s.contacts.payTermNumber}, 0) = 0 then 30 when ${s.contacts.payTermUnit} = 'months' then ${s.contacts.payTermNumber} * 30 else ${s.contacts.payTermNumber} end`.as("days") })
    .from(s.contacts).leftJoin(s.customerGroups, eq(s.customerGroups.id, s.contacts.customerGroupId))
    .where(and(eq(s.contacts.businessId, bid), sql`${s.contacts.deletedAt} is null`, eq(s.contacts.isActive, true), sql`${s.contacts.kind} in (${side}, 'both')`, eq(s.contacts.isDefault, false)))
    .as("per");
  // added up in the database: one row back instead of every contact's balance
  const [r] = await db.select({
    count: sql<number>`count(*)::int`,
    due: sql<string>`round(coalesce(sum(${per.balance}) filter (where ${per.balance} > 0.005), 0), 2)::text`,
    credit: sql<string>`round(coalesce(-sum(${per.balance}) filter (where ${per.balance} < -0.005), 0), 2)::text`,
    withDue: sql<number>`(count(*) filter (where ${per.balance} > 0.005))::int`,
    overdue: sql<number>`(count(*) filter (where ${per.balance} > 0.005 and ${per.oldestOpen} is not null
      and extract(epoch from now() - ${per.oldestOpen}::date::timestamptz) / 86400 > ${per.days}))::int`,
  }).from(per);
  return { count: Number(r?.count ?? 0), due: r?.due ?? "0.00", credit: r?.credit ?? "0.00", withDue: Number(r?.withDue ?? 0), overdue: Number(r?.overdue ?? 0) };
}

/** Lifetime figures for the contact page header (Overview tab). */
export async function contactInsights(session: Session, contactId: number, side: Side) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const docType = side === "customer" ? "sale" : "purchase";
  const retType = side === "customer" ? "sale_return" : "purchase_return";
  const billed = side === "customer" ? sql`status = 'final'` : sql`status in ('received', 'partially_received')`;
  const [r] = await db.execute<{ lifetime: string; docs: number; returns: string; last_at: string | null; last_no: string | null; last_total: string | null; avg_days: string | null; open_docs: number; unallocated: string; open_credit: string }>(sql`
    select
      coalesce((select sum(grand_total) from documents where contact_id = ${contactId} and business_id = ${bid} and type = ${docType} and ${billed}), 0) as lifetime,
      (select count(*)::int from documents where contact_id = ${contactId} and business_id = ${bid} and type = ${docType} and ${billed}) as docs,
      coalesce((select sum(grand_total) from documents where contact_id = ${contactId} and business_id = ${bid} and type = ${retType} and status = 'final'), 0) as returns,
      (select doc_date::text from documents where contact_id = ${contactId} and business_id = ${bid} and type = ${docType} and ${billed} order by doc_date desc, id desc limit 1) as last_at,
      (select doc_no from documents where contact_id = ${contactId} and business_id = ${bid} and type = ${docType} and ${billed} order by doc_date desc, id desc limit 1) as last_no,
      (select grand_total::text from documents where contact_id = ${contactId} and business_id = ${bid} and type = ${docType} and ${billed} order by doc_date desc, id desc limit 1) as last_total,
      -- how long a bill takes to be fully paid: document date → the payment that settled it
      (select round(avg(extract(epoch from (last_pay - d.doc_date)) / 86400)::numeric, 1)::text from (
         select d.doc_date, (select max(p.paid_at) from payment_allocations al join payments p on p.id = al.payment_id where al.document_id = d.id and p.deleted_at is null) as last_pay
         from documents d where d.contact_id = ${contactId} and d.business_id = ${bid} and d.type = ${docType} and ${billed} and d.payment_status = 'paid') d where last_pay is not null) as avg_days,
      (select count(*)::int from documents where contact_id = ${contactId} and business_id = ${bid} and type = ${docType} and ${billed} and grand_total - paid_total > 0.005) as open_docs,
      -- money held for them: payments not (fully) allocated to any document or the opening balance
      coalesce((select sum(p.amount - p.opening_amount - coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0)) from payments p
                where p.contact_id = ${contactId} and p.business_id = ${bid} and p.deleted_at is null and p.purpose <> 'deposit' and p.direction = ${side === "customer" ? "in" : "out"} and not p.is_refund), 0)
      -- less money already handed back out of that advance (refunds not set against a credit note)
      - coalesce((select sum(p.amount - coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0)) from payments p
                where p.contact_id = ${contactId} and p.business_id = ${bid} and p.deleted_at is null and p.purpose <> 'deposit' and p.direction = ${side === "customer" ? "out" : "in"} and p.is_refund), 0) as unallocated,
      -- credit notes not refunded and not set against a bill
      coalesce((select sum(grand_total - paid_total) from documents where contact_id = ${contactId} and business_id = ${bid} and type = ${retType} and status = 'final'), 0) as open_credit`);
  return {
    lifetime: r?.lifetime ?? "0", docs: Number(r?.docs ?? 0), returns: r?.returns ?? "0",
    last: r?.last_at ? { at: r.last_at, docNo: r.last_no, total: r.last_total } : null,
    avgDaysToPay: r?.avg_days != null ? Number(r.avg_days) : null,
    openDocs: Number(r?.open_docs ?? 0),
    heldForThem: (Number(r?.unallocated ?? 0) + Number(r?.open_credit ?? 0)).toFixed(2),
  };
}

/** Documents of one type for the contact's tabs (Sales / Purchases / Returns), newest first. */
export async function contactDocuments(session: Session, contactId: number, type: "sale" | "purchase" | "sale_return" | "purchase_return", limit = 50) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  return db.execute<{ id: number; doc_no: string | null; doc_date: string; status: string; payment_status: string; grand_total: string; paid_total: string; location: string | null; items: string | null; parent_id: number | null; notes: string | null; sub_type: string | null; lane_id: number | null; merged_into: string | null }>(sql`
    select d.id, d.doc_no, d.doc_date::text, d.status, d.payment_status, d.grand_total, d.paid_total, l.name as location, d.parent_id, d.notes,
           d.sub_type, d.lane_id, d.meta->'mergedInto'->>'docNo' as merged_into,
           (select string_agg(coalesce(nullif(dl.description, ''), p.name || case when v.name <> 'DEFAULT' then ' - ' || v.name else '' end), ', ' order by dl.line_no) from (select * from document_lines where document_id = d.id order by line_no limit 3) dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id) as items
    from documents d left join locations l on l.id = d.location_id
    where d.contact_id = ${contactId} and d.business_id = ${bid} and d.type = ${type} and d.status <> 'draft' and not (d.status = 'cancelled' and d.doc_no is null) /* an order folded into a running bill */
    order by d.doc_date desc, d.id desc limit ${limit}`);
}

/** Every payment with the contact, with the documents it settled. */
export async function contactPayments(session: Session, contactId: number, limit = 50) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  return db.execute<{ id: number; paid_at: string; direction: string; is_refund: boolean; amount: string; method: string | null; account: string | null; reference_no: string | null; note: string | null; docs: string | null; unallocated: string }>(sql`
    select p.id, p.paid_at::text, p.direction, p.is_refund, p.amount, pm.name as method, pa.name as account, p.reference_no, p.note,
           nullif(concat_ws(', ', case when p.opening_amount > 0 then 'Opening balance' end,
             (select string_agg(d.doc_no, ', ' order by d.id) from payment_allocations al join documents d on d.id = al.document_id where al.payment_id = p.id)), '') as docs,
           (p.amount - p.opening_amount - coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0))::text as unallocated
    from payments p left join payment_methods pm on pm.id = p.payment_method_id left join payment_accounts pa on pa.id = p.account_id
    where p.contact_id = ${contactId} and p.business_id = ${bid} and p.deleted_at is null
    order by p.paid_at desc, p.id desc limit ${limit}`);
}

/** Supplier tab "Stock": what we have bought from them — quantity and value per product, last purchase. */
export async function supplierStock(session: Session, contactId: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  return db.execute<{ product: string; variation: string; sku: string | null; unit: string | null; qty: string; value: string; last_at: string | null; last_cost: string | null }>(sql`
    select p.name as product, v.name as variation, v.sku, u.short_name as unit,
           sum(dl.quantity_received) as qty, sum(dl.quantity_received * dl.unit_price_exc) as value,
           max(d.doc_date)::text as last_at,
           (select dl2.unit_price_exc::text from document_lines dl2 join documents d2 on d2.id = dl2.document_id
             where dl2.variation_id = v.id and d2.contact_id = ${contactId} and d2.type = 'purchase' and d2.status in ('received', 'partially_received') order by d2.doc_date desc, dl2.id desc limit 1) as last_cost
    from document_lines dl join documents d on d.id = dl.document_id
    join variations v on v.id = dl.variation_id join products p on p.id = v.product_id left join units u on u.id = p.unit_id
    where d.contact_id = ${contactId} and d.business_id = ${bid} and d.type = 'purchase' and d.status in ('received', 'partially_received') and dl.quantity_received > 0
    group by p.name, v.id, v.name, v.sku, u.short_name
    order by sum(dl.quantity_received * dl.unit_price_exc) desc`);
}
