"use server";
import { and, eq, sql, isNull } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { assertServerSession, type Session } from "@/lib/auth/session";

export type AccountStatementRow = {
  id: number;
  at: string;
  kind: string;
  ref: string | null;
  docNos: string | null;
  docId: number | null;
  docType: string | null;
  contactName: string | null;
  contactId: number | null;
  method: string | null;
  note: string | null;
  inflow: string;
  outflow: string;
  balance: string;
};

export async function paymentAccountStatement(
  session: Session,
  accountId: number,
  range?: { from?: string; to?: string }
) {
  assertServerSession(session);
  const db = await getDb();
  const bid = session.business!.id;

  const [acc] = await db
    .select({
      id: s.paymentAccounts.id,
      name: s.paymentAccounts.name,
      accountNumber: s.paymentAccounts.accountNumber,
      bankName: s.paymentAccounts.bankName,
      ifsc: s.paymentAccounts.ifsc,
      upiId: s.paymentAccounts.upiId,
      openingBalance: s.paymentAccounts.openingBalance,
      openingDate: s.paymentAccounts.openingDate,
      note: s.paymentAccounts.note,
      isClosed: s.paymentAccounts.isClosed,
      accountTypeName: s.accountTypes.name,
      locationName: s.locations.name,
    })
    .from(s.paymentAccounts)
    .leftJoin(s.accountTypes, eq(s.accountTypes.id, s.paymentAccounts.accountTypeId))
    .leftJoin(s.locations, eq(s.locations.id, s.paymentAccounts.locationId))
    .where(and(eq(s.paymentAccounts.id, accountId), eq(s.paymentAccounts.businessId, bid), isNull(s.paymentAccounts.deletedAt)));

  if (!acc) throw new AppError("Payment account not found");

  const rawRows = await db.execute<{
    id: number;
    paid_at: string;
    direction: "in" | "out";
    amount: string;
    reference_no: string | null;
    note: string | null;
    is_refund: boolean;
    is_change_return: boolean;
    payment_method_name: string | null;
    contact_id: number | null;
    contact_name: string | null;
    contact_kind: string | null;
    doc_nos: string | null;
    primary_doc_id: number | null;
    doc_type: string | null;
  }>(sql`
    select
      p.id,
      p.paid_at,
      p.direction,
      p.amount,
      p.reference_no,
      p.note,
      p.is_refund,
      p.is_change_return,
      pm.name as payment_method_name,
      c.id as contact_id,
      c.display_name as contact_name,
      c.kind as contact_kind,
      (select string_agg(d.doc_no, ', ') from payment_allocations pa join documents d on d.id = pa.document_id where pa.payment_id = p.id) as doc_nos,
      (select pa.document_id from payment_allocations pa where pa.payment_id = p.id limit 1) as primary_doc_id,
      (select d.type from payment_allocations pa join documents d on d.id = pa.document_id where pa.payment_id = p.id limit 1) as doc_type
    from payments p
    left join payment_methods pm on pm.id = p.payment_method_id
    left join contacts c on c.id = p.contact_id
    where p.account_id = ${accountId}
      and p.business_id = ${bid}
      and p.deleted_at is null
    order by p.paid_at asc, p.id asc
  `);

  let bal = new Decimal(acc.openingBalance ?? 0);
  const from = range?.from ? new Date(range.from) : null;
  const to = range?.to ? new Date(range.to + "T23:59:59.999Z") : null;

  let periodOpening = bal;
  const rows: AccountStatementRow[] = [];
  let totalIn = new Decimal(0);
  let totalOut = new Decimal(0);

  for (const r of rawRows) {
    const at = new Date(r.paid_at);
    const amt = new Decimal(r.amount);
    const isIn = r.direction === "in";

    if (from && at < from) {
      if (isIn) {
        bal = bal.plus(amt);
      } else {
        bal = bal.minus(amt);
      }
      periodOpening = bal;
      continue;
    }

    if (to && at > to) break;

    if (isIn) {
      bal = bal.plus(amt);
      totalIn = totalIn.plus(amt);
    } else {
      bal = bal.minus(amt);
      totalOut = totalOut.plus(amt);
    }

    let kind = "Payment";
    if (r.is_refund) kind = "Refund";
    else if (r.is_change_return) kind = "Change Returned";
    else if (r.doc_type === "sale") kind = "Sale Receipt";
    else if (r.doc_type === "purchase") kind = "Supplier Payment";
    else if (r.doc_type === "expense") kind = "Expense";
    else if (isIn && r.contact_kind === "customer") kind = "Customer Receipt";
    else if (!isIn && r.contact_kind === "supplier") kind = "Supplier Payment";
    else kind = isIn ? "Deposit / Money In" : "Withdrawal / Money Out";

    rows.push({
      id: Number(r.id),
      at: at.toISOString(),
      kind,
      ref: r.reference_no,
      docNos: r.doc_nos,
      docId: r.primary_doc_id ? Number(r.primary_doc_id) : null,
      docType: r.doc_type,
      contactName: r.contact_name,
      contactId: r.contact_id ? Number(r.contact_id) : null,
      method: r.payment_method_name,
      note: r.note,
      inflow: isIn ? amt.toFixed(2) : "",
      outflow: !isIn ? amt.toFixed(2) : "",
      balance: bal.toFixed(2),
    });
  }

  return {
    account: acc,
    opening: periodOpening.toFixed(2),
    closing: bal.toFixed(2),
    totalIn: totalIn.toFixed(2),
    totalOut: totalOut.toFixed(2),
    rows,
  };
}
