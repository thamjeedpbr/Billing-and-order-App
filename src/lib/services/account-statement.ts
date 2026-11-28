"use server";
import { and, eq, sql, isNull } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { assertServerSession, type Session } from "@/lib/auth/session";
import { myAccountsWhere } from "@/lib/auth/locations";

export type AccountStatementRow = {
  id: number;
  at: string;
  kind: string;
  /** What else the payment did: advance kept, opening balance, later used from the wallet, order token … */
  detail: string | null;
  /** Colour of the label: money in / out, or an advance / wallet movement. */
  tone: "in" | "out" | "advance";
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
    .where(and(eq(s.paymentAccounts.id, accountId), eq(s.paymentAccounts.businessId, bid), isNull(s.paymentAccounts.deletedAt), myAccountsWhere(session)));

  if (!acc) throw new AppError("Payment account not found"); // also another branch's account

  // Allocations a bill took later from the wallet (documents.meta.walletPaid) are not what the payment was for when
  // it was made — they are listed as "later used on …"; the label follows what the money did on the day.
  const walletTagged = sql`exists (select 1 from jsonb_array_elements(coalesce(d.meta->'walletPaid', '[]'::jsonb)) e where (e->>'paymentId')::bigint = pa.payment_id)`;
  const rawRows = await db.execute<{
    id: number; paid_at: string; direction: "in" | "out"; amount: string; opening_amount: string; reference_no: string | null; note: string | null;
    is_refund: boolean; is_change_return: boolean; payment_method_name: string | null;
    contact_id: number | null; contact_name: string | null; contact_kind: string | null; contact_default: boolean | null; ledger_name: string | null;
    doc_nos: string | null; doc_types: string[] | null; paid_amt: string; primary_doc_id: number | null; doc_type: string | null; token: string | null;
    used_later: string | null; transfer_id: string | null;
  }>(sql`
    select p.id, p.paid_at, p.direction, p.transfer_id,
      coalesce((select trim(su.first_name || ' ' || coalesce(su.last_name, '')) || ' (staff)' from users su where p.ledger_key = 'staff:' || su.id),
               (select lg.name from ledgers lg where p.ledger_key = 'ledger:' || lg.id)) as ledger_name, p.amount, p.opening_amount, p.reference_no, p.note, p.is_refund, p.is_change_return,
      pm.name as payment_method_name, c.id as contact_id, c.display_name as contact_name, c.kind as contact_kind, c.is_default as contact_default,
      (select string_agg(coalesce(d.doc_no, '#' || d.id), ', ' order by d.id) from payment_allocations pa join documents d on d.id = pa.document_id where pa.payment_id = p.id and not ${walletTagged}) as doc_nos,
      (select array_agg(distinct d.type) from payment_allocations pa join documents d on d.id = pa.document_id where pa.payment_id = p.id and not ${walletTagged}) as doc_types,
      coalesce((select sum(pa.amount) from payment_allocations pa join documents d on d.id = pa.document_id where pa.payment_id = p.id and not ${walletTagged}), 0) as paid_amt,
      (select d.id from payment_allocations pa join documents d on d.id = pa.document_id where pa.payment_id = p.id and not ${walletTagged} order by d.id limit 1) as primary_doc_id,
      (select d.type from payment_allocations pa join documents d on d.id = pa.document_id where pa.payment_id = p.id and not ${walletTagged} order by d.id limit 1) as doc_type,
      (select d.token_no from payment_allocations pa join documents d on d.id = pa.document_id where pa.payment_id = p.id and d.type = 'sales_order' limit 1) as token,
      (select string_agg(coalesce(d.doc_no, '#' || d.id), ', ' order by d.id) from payment_allocations pa join documents d on d.id = pa.document_id where pa.payment_id = p.id and ${walletTagged}) as used_later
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

    const { kind, detail, tone } = describe(r, isIn);

    rows.push({
      id: Number(r.id),
      at: at.toISOString(),
      kind,
      detail,
      tone,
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

const money2 = (v: Decimal.Value) => new Decimal(v).toFixed(2);

/**
 * What a payment was, in words, from what it did when it was made: a bill paid, an order advance, money kept as an
 * advance (wallet), the opening balance, a wallet top-up / withdrawal, a refund. "Customer or supplier" follows the
 * money's direction, so a contact that is both reads right.
 */
function describe(r: {
  direction: "in" | "out"; amount: string; opening_amount: string; note: string | null; is_refund: boolean; is_change_return: boolean;
  contact_id: number | null; contact_kind: string | null; contact_default: boolean | null; doc_types: string[] | null; doc_nos: string | null;
  paid_amt: string; token: string | null; used_later: string | null; transfer_id?: string | null; ledger_name?: string | null;
}, isIn: boolean): { kind: string; detail: string | null; tone: "in" | "out" | "advance" } {
  const types = new Set(r.doc_types ?? []);
  const note = r.note ?? "";
  const party = r.contact_id && !r.contact_default;
  // a customer pays us / a supplier is paid; refunds run the other way
  const customerSide = r.is_refund ? !isIn : isIn;
  const opening = new Decimal(r.opening_amount ?? 0);
  const kept = Decimal.max(new Decimal(r.amount).minus(opening).minus(r.paid_amt ?? 0), 0); // left as advance when made
  const extra: string[] = [];
  const later = r.used_later ? `advance later used on ${r.used_later}` : null;
  const out = (kind: string, tone: "in" | "out" | "advance") => ({ kind, detail: extra.concat(later ? [later] : []).join(" · ") || null, tone });

  if (r.transfer_id) return out(isIn ? "Transfer in" : "Transfer out", isIn ? "in" : "out");
  if (r.ledger_name) return out(`${isIn ? "Received from" : "Paid to"} ${r.ledger_name}`, isIn ? "in" : "out");
  if (r.is_change_return) return out("Change returned", "out");
  if (r.is_refund) {
    if (note.startsWith("Wallet withdrawal")) return out(customerSide ? "Wallet withdrawal" : "Wallet — supplier returned", isIn ? "in" : "out");
    if (types.has("sale_return")) return out("Credit note refund", "out");
    if (types.has("purchase_return")) return out("Debit note refund", "in");
    if (types.has("sale") || types.has("purchase")) return out(customerSide ? "Refund to customer" : "Refund from supplier", isIn ? "in" : "out");
    return out(customerSide ? "Advance refunded" : "Advance returned by supplier", "advance");
  }
  if (note.startsWith("Wallet top-up")) return out(customerSide ? "Wallet top-up" : "Paid ahead (wallet)", "advance");
  if (types.has("expense")) return out("Expense", "out");
  if (opening.gt(0.004)) extra.push(`${money2(opening)} against opening balance`);
  if (types.has("sales_order")) {
    if (r.token) extra.unshift(`token #${r.token}`);
    return out("Order advance", "advance");
  }
  if (types.has("sale") || types.has("purchase")) {
    if (kept.gt(0.004)) extra.push(`${money2(kept)} kept as advance`);
    return out(types.has("sale") ? "Sale receipt" : "Supplier payment", isIn ? "in" : "out");
  }
  if (opening.gt(0.004) && kept.lte(0.004)) { extra.shift(); return out(customerSide ? "Opening balance received" : "Opening balance paid", isIn ? "in" : "out"); }
  if (party) return out(customerSide ? "Advance received" : "Advance paid", "advance");
  return out(isIn ? "Deposit / Money in" : "Withdrawal / Money out", isIn ? "in" : "out");
}
