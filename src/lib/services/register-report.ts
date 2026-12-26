import { and, eq, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { can, assertServerSession, type Session } from "@/lib/auth/session";
import { registerTotals } from "./register";
import type { Tx } from "./stock";
import { inMyLocations } from "@/lib/auth/locations";

/**
 * The day report of one cash register session (open → close): what was sold, how it was paid, money received and paid
 * out from the counter, expenses, and the drawer count. Read at close (Simple POS) and printed on the 80 mm receipt
 * printer (/print/register/[id]). Works on an open register too — live totals, no count yet.
 * Everything is derived from payments.cash_register_id and documents.meta.registerId, like registerTotals.
 */
export type RegisterReport = {
  id: number; status: string; cashier: string; location: string; openedAt: string; closedAt: string | null; note: string | null;
  cash: { opening: string; net: string; expected: string; counted: string | null; diff: string | null };
  sales: { bills: number; total: string; discount: string; cancelled: number; cancelledTotal: string };
  byMethod: Array<{ method: string; isCash: boolean; received: string; paidOut: string; net: string }>;
  /** Money in that is not for this register's own bills: dues on older bills, advances, other income. */
  received: Array<{ who: string; what: string | null; method: string; amount: string }>;
  refunds: Array<{ who: string; what: string | null; method: string; amount: string }>;
  expenses: Array<{ head: string; note: string | null; method: string; amount: string }>;
  /** Other money out: suppliers, salaries / advances to staff, a customer's advance given back, ledger payments. */
  paidOut: Array<{ who: string; what: string | null; method: string; amount: string }>;
  items: Array<{ name: string; qty: string; unit: string | null; amount: string }>;
};

type PayRow = {
  direction: "in" | "out"; amount: string; is_refund: boolean; is_change_return: boolean; note: string | null; method: string; is_cash: boolean;
  contact: string | null; ledger: string | null; doc_type: string | null; doc_no: string | null; doc_register: string | null; doc_notes: string | null;
  head: string | null; for_user: string | null;
};

/** Signed-in view: your own register (view_own / close), anyone's with cash_register.view_all. */
export async function registerReport(session: Session, registerId: number): Promise<RegisterReport | null> {
  assertServerSession(session);
  const db = await getDb();
  const [own] = await db.select({ userId: s.cashRegisters.userId, locationId: s.cashRegisters.locationId }).from(s.cashRegisters).where(and(eq(s.cashRegisters.id, registerId), eq(s.cashRegisters.businessId, session.business!.id)));
  if (!own) return null;
  const ok = own.userId === session.user.id ? can(session, "cash_register.view_own") || can(session, "cash_register.close") || can(session, "cash_register.view_all") : can(session, "cash_register.view_all") && inMyLocations(session, own.locationId);
  return ok ? registerReportData(db, session.business!.id, registerId) : null;
}

/** The report itself, no permission check (tests run it inside a rolled-back transaction). */
export async function registerReportData(db: Tx, bid: number, registerId: number): Promise<RegisterReport | null> {
  const [r] = await db.select({ r: s.cashRegisters, first: s.users.firstName, last: s.users.lastName, location: s.locations.name }).from(s.cashRegisters)
    .innerJoin(s.users, eq(s.users.id, s.cashRegisters.userId)).innerJoin(s.locations, eq(s.locations.id, s.cashRegisters.locationId))
    .where(and(eq(s.cashRegisters.id, registerId), eq(s.cashRegisters.businessId, bid)));
  if (!r) return null;

  const [totals, pays, [sales], items] = await Promise.all([
    registerTotals(db, registerId),
    db.execute<PayRow>(sql`
      select p.direction, p.amount::text, p.is_refund, p.is_change_return, p.note, pm.name as method, pm.is_cash,
             c.display_name as contact, lg.name as ledger,
             d.type as doc_type, d.doc_no, d.meta->>'registerId' as doc_register, d.notes as doc_notes,
             coalesce(ec.name, al.name) as head, nullif(trim(concat_ws(' ', u.first_name, u.last_name)), '') as for_user
        from payments p
        join payment_methods pm on pm.id = p.payment_method_id
        left join contacts c on c.id = p.contact_id
        left join ledgers lg on p.ledger_key = 'ledger:' || lg.id
        left join lateral (select d.* from payment_allocations a join documents d on d.id = a.document_id where a.payment_id = p.id order by a.amount desc limit 1) d on true
        left join expense_categories ec on ec.id = d.expense_category_id
        left join ledgers al on al.id = d.asset_ledger_id
        left join users u on u.id = d.expense_for_user_id
       where p.cash_register_id = ${registerId} and p.business_id = ${bid} and p.deleted_at is null
       order by p.paid_at, p.id`),
    db.execute<{ bills: number; total: string; discount: string; cancelled: number; cancelled_total: string }>(sql`
      select count(*) filter (where status = 'final')::int as bills,
             coalesce(sum(grand_total) filter (where status = 'final'), 0)::text as total,
             coalesce(sum(discount_amount) filter (where status = 'final'), 0)::text as discount,
             count(*) filter (where status = 'cancelled')::int as cancelled,
             coalesce(sum(grand_total) filter (where status = 'cancelled'), 0)::text as cancelled_total
        from documents where business_id = ${bid} and type = 'sale' and (meta->>'registerId')::bigint = ${registerId}`),
    db.execute<{ name: string; qty: string; unit: string | null; amount: string }>(sql`
      select coalesce(nullif(l.description, ''), pr.name || case when v.name is null or v.name = 'DEFAULT' then '' else ' - ' || v.name end) as name,
             sum(l.quantity)::text as qty, un.short_name as unit, sum(l.line_total)::text as amount
        from document_lines l
        join documents d on d.id = l.document_id
        join products pr on pr.id = l.product_id
        join variations v on v.id = l.variation_id
        left join units un on un.id = l.unit_id
       where d.business_id = ${bid} and d.type = 'sale' and d.status = 'final' and (d.meta->>'registerId')::bigint = ${registerId} and l.parent_line_id is null
       group by 1, 3 order by sum(l.line_total) desc, 1`),
  ]);

  const received: RegisterReport["received"] = [], refunds: RegisterReport["refunds"] = [], expenses: RegisterReport["expenses"] = [], paidOut: RegisterReport["paidOut"] = [];
  for (const p of pays) {
    if (p.is_change_return) continue; // change handed back on a bill: already netted in the method totals
    const who = p.contact ?? p.ledger ?? p.for_user ?? p.note ?? "—";
    const row = { who, method: p.method, amount: p.amount };
    if (p.is_refund) { refunds.push({ ...row, what: p.doc_no ?? p.note }); continue; }
    if (p.direction === "in") {
      // a payment on one of this register's own bills (or a kitchen order taken here) is just the sale
      if ((p.doc_type === "sale" && p.doc_register === String(registerId)) || p.doc_type === "sales_order") continue;
      received.push({ ...row, what: p.doc_no ? `Bill ${p.doc_no}` : p.contact ? "Advance" : p.note });
      continue;
    }
    if (p.doc_type === "expense") {
      expenses.push({ head: [p.head ?? "Expense", p.for_user].filter(Boolean).join(" · "), note: p.doc_notes, method: p.method, amount: p.amount });
      continue;
    }
    paidOut.push({ ...row, what: p.doc_no ?? p.note });
  }

  const opening = new Decimal(r.r.openingAmount);
  const expected = r.r.expectedAmount != null ? new Decimal(r.r.expectedAmount) : opening.plus(totals.cashNet);
  const counted = r.r.closingAmount != null ? new Decimal(r.r.closingAmount) : null;
  return {
    id: r.r.id, status: r.r.status, cashier: [r.first, r.last].filter(Boolean).join(" "), location: r.location,
    openedAt: r.r.openedAt.toISOString(), closedAt: r.r.closedAt?.toISOString() ?? null, note: r.r.closingNote,
    cash: { opening: opening.toFixed(2), net: totals.cashNet, expected: expected.toFixed(2), counted: counted?.toFixed(2) ?? null, diff: counted ? counted.minus(expected).toFixed(2) : null },
    sales: { bills: sales?.bills ?? 0, total: sales?.total ?? "0", discount: sales?.discount ?? "0", cancelled: sales?.cancelled ?? 0, cancelledTotal: sales?.cancelled_total ?? "0" },
    byMethod: totals.byMethod.map((m) => ({ method: m.method, isCash: m.is_cash, received: String(m.received), paidOut: String(m.refunded), net: new Decimal(m.received).minus(m.refunded).toFixed(2) })),
    received, refunds, expenses, paidOut,
    items: [...items],
  };
}
