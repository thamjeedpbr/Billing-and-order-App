"use server";
import { and, eq, sql, isNull, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { assertServerSession, type Session } from "@/lib/auth/session";
import { myAccountsWhere } from "@/lib/auth/locations";
import { localDay } from "@/lib/dates";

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

/** In SQL, one page of an account statement: `page` from the oldest entry (`newest`: from the latest back), `last` = the latest n. */
export type AccountPageAsk = { page: number; size: number; newest?: boolean } | { last: number };

/**
 * An account's statement for the period. With `page` only that page of entries comes back (balances as of each),
 * worked out in SQL; opening, closing, totals and `total` (entries in the period) are still the whole period's.
 */
export async function paymentAccountStatement(
  session: Session,
  accountId: number,
  range?: { from?: string; to?: string; page?: AccountPageAsk }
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

  // the window is local calendar days on the business clock (docs/06 §18), the same days the ledger and reports use
  const day = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const from = day(range?.from), to = day(range?.to);
  const tz = session.business!.timeZone || "Asia/Kolkata";
  if (range?.page) return { account: acc, ...(await accountPage(db, accountId, bid, acc.openingBalance ?? 0, tz, from, to, range.page)) };

  const rawRows = await accountRows(db, accountId, bid);

  let bal = new Decimal(acc.openingBalance ?? 0);

  let periodOpening = bal;
  const rows: AccountStatementRow[] = [];
  let totalIn = new Decimal(0);
  let totalOut = new Decimal(0);

  for (const r of rawRows) {
    const at = new Date(r.paid_at);
    const amt = new Decimal(r.amount);
    const isIn = r.direction === "in";

    const local = from || to ? localDay(at, tz) : "";
    if (from && local < from) {
      if (isIn) {
        bal = bal.plus(amt);
      } else {
        bal = bal.minus(amt);
      }
      periodOpening = bal;
      continue;
    }

    if (to && local > to) break;

    if (isIn) {
      bal = bal.plus(amt);
      totalIn = totalIn.plus(amt);
    } else {
      bal = bal.minus(amt);
      totalOut = totalOut.plus(amt);
    }

    rows.push(toRow(r, bal));
  }

  return {
    account: acc,
    opening: periodOpening.toFixed(2),
    closing: bal.toFixed(2),
    totalIn: totalIn.toFixed(2),
    totalOut: totalOut.toFixed(2),
    rows,
    total: rows.length,
  };
}

type RawRow = Awaited<ReturnType<typeof accountRows>>[number];
const toRow = (r: RawRow, bal: Decimal.Value): AccountStatementRow => {
  const isIn = r.direction === "in"; const amt = new Decimal(r.amount);
  const { kind, detail, tone } = describe(r, isIn);
  return {
    id: Number(r.id), at: new Date(r.paid_at).toISOString(), kind, detail, tone, ref: r.reference_no, docNos: r.doc_nos,
    docId: r.primary_doc_id ? Number(r.primary_doc_id) : null, docType: r.doc_type, contactName: r.contact_name, contactId: r.contact_id ? Number(r.contact_id) : null,
    method: r.payment_method_name, note: r.note, inflow: isIn ? amt.toFixed(2) : "", outflow: !isIn ? amt.toFixed(2) : "", balance: new Decimal(bal).toFixed(2),
  };
};

/** The statement's page in SQL, the same rules as the walk above: before `from` folds into the opening, then the balance runs on. */
async function accountPage(db: Awaited<ReturnType<typeof getDb>>, accountId: number, bid: number, base: Decimal.Value, tz: string, from: string | null, to: string | null, ask: AccountPageAsk) {
  const day = sql`((p.paid_at at time zone ${tz})::date)`;
  const clamp = (n: number, hi: number) => Math.min(Math.max(Math.trunc(n) || 1, 1), hi);
  const size = "last" in ask ? clamp(ask.last, 1000) : clamp(ask.size, 1000);
  const page = "last" in ask
    ? sql`select * from w order by n desc limit ${size}`
    : sql`select * from w order by n ${ask.newest ? sql`desc` : sql``} limit ${size} offset ${(clamp(ask.page, 1_000_000) - 1) * size}`;
  const head = await db.execute<{ id: number | null; run: string | null; total: number; before: string; sum: string; tin: string; tout: string }>(sql`
    with x as materialized (
      select p.id, p.paid_at, ${day} as day, case when p.direction = 'in' then p.amount else -p.amount end as amt, row_number() over (order by p.paid_at, p.id) as n
        from payments p where p.account_id = ${accountId} and p.business_id = ${bid} and p.deleted_at is null
    ), b as (select coalesce(sum(amt) filter (where ${from ? sql`day < ${from}::date` : sql`false`}), 0) as before from x),
    w as (
      select x.*, sum(amt) over (order by n rows between unbounded preceding and current row) as run from x
       where ${from ? sql`day >= ${from}::date` : sql`true`} and ${to ? sql`day <= ${to}::date` : sql`true`}
    ), t as (
      select count(*)::int as total, coalesce(sum(amt), 0) as sum, coalesce(sum(amt) filter (where amt > 0), 0) as tin, coalesce(sum(-amt) filter (where amt < 0), 0) as tout from w
    ), pg as (${page})
    select pg.id, pg.run, t.total, b.before, t.sum, t.tin, t.tout from t cross join b left join pg on true order by pg.n nulls first`);
  const opening = new Decimal(base).plus(head[0]?.before ?? 0);
  const ids = head.filter((h) => h.id != null).map((h) => Number(h.id));
  const raw = ids.length ? await accountRows(db, accountId, bid, sql`and p.id = any(${`{${ids.join(",")}}`}::bigint[])`) : [];
  const run = new Map(head.filter((h) => h.id != null).map((h) => [Number(h.id), h.run!]));
  const t = head[0];
  return {
    opening: opening.toFixed(2), closing: opening.plus(t?.sum ?? 0).toFixed(2),
    totalIn: new Decimal(t?.tin ?? 0).toFixed(2), totalOut: new Decimal(t?.tout ?? 0).toFixed(2),
    rows: raw.map((r) => toRow(r, opening.plus(run.get(Number(r.id)) ?? 0))), total: t?.total ?? 0,
  };
}


/** Each payment on the account with what it paid (bills, advance, wallet…): heavy per row, so a page asks `only` for its ids. */
async function accountRows(db: Awaited<ReturnType<typeof getDb>>, accountId: number, bid: number, only?: SQL) {
  // Allocations a bill took later from the wallet (documents.meta.walletPaid) are not what the payment was for when
  // it was made — they are listed as "later used on …"; the label follows what the money did on the day.
  const walletTagged = sql`exists (select 1 from jsonb_array_elements(coalesce(d.meta->'walletPaid', '[]'::jsonb)) e where (e->>'paymentId')::bigint = pa.payment_id)`;
  return db.execute<{
    id: number; paid_at: string; direction: "in" | "out"; amount: string; opening_amount: string; reference_no: string | null; note: string | null;
    is_refund: boolean; is_change_return: boolean; payment_method_name: string | null;
    contact_id: number | null; contact_name: string | null; contact_kind: string | null; contact_default: boolean | null; ledger_name: string | null;
    doc_nos: string | null; doc_types: string[] | null; paid_amt: string; primary_doc_id: number | null; doc_type: string | null; token: string | null;
    used_later: string | null; transfer_id: string | null; reason: string | null;
  }>(sql`
    select p.id, p.paid_at, p.direction, p.transfer_id, (select v.reason from money_vouchers v where v.id = p.voucher_id) as reason,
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
      ${only ?? sql``}
    order by p.paid_at asc, p.id asc
  `);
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
  paid_amt: string; token: string | null; used_later: string | null; transfer_id?: string | null; reason?: string | null; ledger_name?: string | null;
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

  if (r.reason === "adjust") return out("Adjustment", isIn ? "in" : "out");
  if (r.reason === "share") return out(`Profit share${r.ledger_name ? ` to ${r.ledger_name}` : ""}`, "out");
  if (r.reason === "self") return out("Self transfer", isIn ? "in" : "out");
  if (r.reason === "branch" || r.reason === "master") return out(isIn ? "Received by transfer" : "Sent by transfer", isIn ? "in" : "out");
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
