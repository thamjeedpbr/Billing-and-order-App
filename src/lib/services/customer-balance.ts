import "server-only";
import { sql, type SQLWrapper } from "drizzle-orm";
import Decimal from "decimal.js";
import type { Tx } from "./stock";
import { paymentOnSideSql } from "./contact-side";

/**
 * A customer's account balance — the same figure as the closing balance of their statement (ledger.ts contactLedger):
 * opening balance + billed invoices − credit notes − money received + money paid back (refunds). Positive = they owe
 * us; negative = we hold their money (an advance, or an order paid ahead). Payments that settled an expense are not
 * trade with the customer, and a held refundable deposit counts only once set against a bill, as on the statement.
 *
 * Used for "Outstanding due" on the sale screen / POS and for the credit-limit check, so an advance or a payment
 * against the opening balance counts (summing only unpaid invoices missed both).
 */
export const customerBalanceSql = (contactId: SQLWrapper | number) => sql`(
  -- review M6: the statement's own rules for a contact that is both customer and supplier — an opening balance counts
  -- here only when it is receivable, and only customer-side payments. (Money an investor keeps for investments stays in
  -- this total — their total with us; the statement moves it out and spendableWallet keeps it from paying bills.)
  coalesce((select case when c.opening_balance_type = 'receivable' then c.opening_balance when c.kind = 'both' then 0 else -c.opening_balance end from contacts c where c.id = ${contactId}), 0)
  + coalesce((select sum(case when d.type = 'sale' then d.grand_total else -d.grand_total end) from documents d
      where d.contact_id = ${contactId} and d.type in ('sale', 'sale_return') and d.status = 'final'), 0)
  - coalesce((select sum(case when p.direction = 'in' then p.amount else -p.amount end) from payments p
      where p.contact_id = ${contactId} and p.deleted_at is null and p.purpose <> 'deposit'
        and not exists (select 1 from payment_allocations ea join documents ed on ed.id = ea.document_id where ea.payment_id = p.id and ed.type = 'expense')
        and (not exists (select 1 from contacts cb where cb.id = ${contactId} and cb.kind = 'both') or ${paymentOnSideSql("p", "customer")})), 0)
  -- a refundable deposit counts only the part set against a final bill (held money and its refund are not trade), as on the statement
  - coalesce((select sum(a.amount) from payments p join payment_allocations a on a.payment_id = p.id join documents d on d.id = a.document_id and d.status = 'final'
      where p.contact_id = ${contactId} and p.deleted_at is null and p.purpose = 'deposit' and p.direction = 'in' and not p.is_refund), 0)
  + coalesce((select sum(case when l.dr_key = 'contact:' || ${contactId} || ':c' then l.amount else -l.amount end)
      from journal_lines l join journals j on j.id = l.journal_id
      where j.cancelled_at is null and (l.dr_key = 'contact:' || ${contactId} || ':c' or l.cr_key = 'contact:' || ${contactId} || ':c')), 0)
)`;

export type WalletSide = "customer" | "supplier";
/** Money toward us from a customer is "in"; our advance to a supplier is "out". Refunds run the other way. */
const PAY_DIR = (side: WalletSide) => (side === "customer" ? "in" : "out");
const REFUND_DIR = (side: WalletSide) => (side === "customer" ? "out" : "in");

/**
 * Wallet = advances: for a customer, money received and not set against any bill (or the opening balance); for a
 * supplier, money we paid them ahead. Less refunds not set against a credit / debit note. Notes are not in it (they
 * refund / settle on their own). Same money settle-post heldForContact treats as held, without the notes.
 */
export async function walletBalance(db: Tx, contactId: number, side: WalletSide = "customer") {
  const [r] = await db.execute<{ w: string }>(sql`select
    coalesce((select sum(p.amount - p.opening_amount - coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0)) from payments p
      where p.contact_id = ${contactId} and p.deleted_at is null and p.purpose <> 'deposit' and p.direction = ${PAY_DIR(side)} and not p.is_refund), 0)
    - coalesce((select sum(p.amount - coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0)) from payments p
      where p.contact_id = ${contactId} and p.deleted_at is null and p.purpose <> 'deposit' and p.direction = ${REFUND_DIR(side)} and p.is_refund), 0) as w`);
  return Decimal.max(new Decimal(r?.w ?? 0), 0);
}

/**
 * modules/investments.md: how much of a customer's wallet is locked for investments (0 for anyone who is not an
 * investor). `lock` takes the investor row's lock, so a spend and a lock on one wallet run one after the other.
 */
export async function walletLocked(db: Tx, contactId: number, opts: { lock?: boolean } = {}) {
  // locked + already in deals (modules/investments.md Phase 2): neither can be spent or taken out
  const [r] = await db.execute<{ l: string }>(sql`select locked_amount + invested_amount as l from investors where contact_id = ${contactId} ${opts.lock ? sql`for update` : sql``}`);
  return new Decimal(r?.l ?? 0);
}

/**
 * The wallet the contact may spend or take out: the balance less what is locked for investments (customer side only —
 * a supplier's wallet is our advance to them). Every "pay from wallet", wallet withdraw and money back uses this.
 */
export async function spendableWallet(db: Tx, contactId: number, side: WalletSide = "customer", opts: { lock?: boolean } = {}) {
  const w = await walletBalance(db, contactId, side);
  if (side !== "customer") return w;
  return Decimal.max(w.minus(await walletLocked(db, contactId, opts)), 0);
}

/**
 * Pay part of a bill (invoice or purchase) from the wallet: set the contact's advance payments against it, oldest
 * first. No new money is recorded (cash / bank books and the register do not change) — only which bill the earlier
 * payment is set against. Capped at the wallet and at what the bill still owes; returns what was applied. The bill
 * records the payments it used (meta.walletPaid), so cancelling it / removing the payment puts the money back in the
 * wallet instead of deleting the advance (voidDocumentPayments / purchases deletePayment). Caller refreshes paid.
 */
export async function spendWallet(tx: Tx, contactId: number, docId: number, want: Decimal.Value, side: WalletSide = "customer",
  /** Use these records' own advances first (a repair job's / rental's advance on its own bill), then the oldest. */
  prefer?: { refType: string; refIds: number[] }) {
  const [doc] = await tx.execute<{ due: string }>(sql`select greatest(grand_total - paid_total, 0) as due from documents where id = ${docId} for update`);
  // never the part locked for investments (modules/investments.md)
  let left = Decimal.min(new Decimal(want), await spendableWallet(tx, contactId, side, { lock: true }), new Decimal(doc?.due ?? 0));
  const applied = left;
  if (left.lte(0.004)) return new Decimal(0);
  const pays = await tx.execute<{ id: number; free: string }>(sql`
    select p.id, (p.amount - p.opening_amount - coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0)) as free
    from payments p where p.contact_id = ${contactId} and p.deleted_at is null and p.purpose <> 'deposit' and p.direction = ${PAY_DIR(side)} and not p.is_refund
    order by ${prefer?.refIds.length ? sql`coalesce(p.ref_type = ${prefer.refType} and p.ref_id in ${prefer.refIds}, false) desc, ` : sql``}p.paid_at, p.id for update`);
  const used: Array<{ paymentId: number; amount: string }> = [];
  for (const p of pays) {
    if (left.lte(0.004)) break;
    const take = Decimal.min(new Decimal(p.free), left);
    if (take.lte(0.004)) continue;
    await tx.execute(sql`insert into payment_allocations (payment_id, document_id, amount) values (${p.id}, ${docId}, ${take.toFixed(4)})
      on conflict (payment_id, document_id) do update set amount = payment_allocations.amount + excluded.amount`);
    used.push({ paymentId: Number(p.id), amount: take.toFixed(2) });
    left = left.minus(take);
  }
  await tagWalletUse(tx, docId, used);
  return applied.minus(left);
}

/** Record on a bill which advance payments it used (wallet history reads these; cancel / remove give them back). */
export async function tagWalletUse(tx: Tx, docId: number, used: Array<{ paymentId: number; amount: string }>) {
  if (used.length) await tx.execute(sql`update documents set meta = meta || jsonb_build_object('walletPaid', coalesce(meta->'walletPaid', '[]'::jsonb) || ${JSON.stringify(used)}::jsonb) where id = ${docId}`);
}

/** Payment ids a bill took from the wallet (they must go back to the wallet, never be voided with the bill). */
export async function walletPaymentIds(tx: Tx, docId: number): Promise<Set<number>> {
  const [r] = await tx.execute<{ ids: number[] | null }>(sql`select array(select (e->>'paymentId')::bigint from jsonb_array_elements(coalesce(meta->'walletPaid', '[]'::jsonb)) e) as ids from documents where id = ${docId}`);
  return new Set((r?.ids ?? []).map(Number));
}

/** Notes on wallet payments (the account statement shows them; the wallet history reads them). */
export const WALLET_TOP_UP = "Wallet top-up";
export const WALLET_WITHDRAW = "Wallet withdrawal";

export type WalletEntry = {
  at: string; kind: "top_up" | "advance" | "used" | "withdraw" | "refund"; amount: string; ref: string | null; docId: number | null;
  docType: string | null; method: string | null; account: string | null; note: string | null; balance: string;
  /** The payment behind a money row (null on "used" rows) and how it was paid — for editing the latest entry. */
  paymentId: number | null; methodId: number | null; accountId: number | null;
  /** Part of the payment is set against a bill / the opening balance, or it is investment profit — it can no longer be corrected from the wallet. */
  locked: boolean;
};

/**
 * Every wallet movement with a running balance (oldest first); the last balance equals walletBalance.
 *  + money in: each advance payment, less what it paid at the time (allocations not taken from the wallet)
 *  − used: allocations a bill took from the wallet (meta.walletPaid)
 *  − out: refunds / withdrawals not set against a credit / debit note
 */
export async function walletEntries(db: Tx, bid: number, contactId: number, side: WalletSide): Promise<WalletEntry[]> {
  const tagged = sql`exists (select 1 from jsonb_array_elements(coalesce(d.meta->'walletPaid', '[]'::jsonb)) e where (e->>'paymentId')::bigint = pa.payment_id)`;
  const rows = await db.execute<{ at: string; kind: string; amount: string; ref: string | null; doc_id: number | null; doc_type: string | null; method: string | null; account: string | null; note: string | null; payment_id: number | null; method_id: number | null; account_id: number | null; locked: boolean }>(sql`
    select * from (
      select p.paid_at as at, case when p.note like ${WALLET_TOP_UP + "%"} then 'top_up' else 'advance' end as kind,
        (p.amount - p.opening_amount - coalesce((select sum(pa.amount) from payment_allocations pa join documents d on d.id = pa.document_id where pa.payment_id = p.id and not ${tagged}), 0)) as amount,
        p.reference_no as ref, null::bigint as doc_id, null::text as doc_type, pm.name as method, acc.name as account, p.note,
        p.id as payment_id, p.payment_method_id as method_id, p.account_id as account_id,
        (p.opening_amount > 0 or p.ref_type = 'investment_deal' or exists (select 1 from payment_allocations where payment_id = p.id)) as locked
      from payments p left join payment_methods pm on pm.id = p.payment_method_id left join payment_accounts acc on acc.id = p.account_id
      where p.business_id = ${bid} and p.contact_id = ${contactId} and p.deleted_at is null and p.purpose <> 'deposit' and p.direction = ${PAY_DIR(side)} and not p.is_refund
      union all
      select coalesce(d.finalised_at, d.doc_date), 'used', -sum(pa.amount), d.doc_no, d.id, d.type, null, null, null, null, null, null, true
      from payment_allocations pa join documents d on d.id = pa.document_id join payments p on p.id = pa.payment_id
      where p.business_id = ${bid} and p.contact_id = ${contactId} and p.deleted_at is null and p.purpose <> 'deposit' and p.direction = ${PAY_DIR(side)} and not p.is_refund and ${tagged}
      group by d.id, d.doc_no, d.type, d.finalised_at, d.doc_date
      union all
      select p.paid_at, case when p.note like ${WALLET_WITHDRAW + "%"} then 'withdraw' else 'refund' end,
        -(p.amount - coalesce((select sum(pa.amount) from payment_allocations pa where pa.payment_id = p.id), 0)),
        p.reference_no, null, null, pm.name, acc.name, p.note, p.id, p.payment_method_id, p.account_id,
        exists (select 1 from payment_allocations where payment_id = p.id)
      from payments p left join payment_methods pm on pm.id = p.payment_method_id left join payment_accounts acc on acc.id = p.account_id
      where p.business_id = ${bid} and p.contact_id = ${contactId} and p.deleted_at is null and p.purpose <> 'deposit' and p.direction = ${REFUND_DIR(side)} and p.is_refund
    ) w where abs(amount) > 0.004 order by at, kind`);
  let bal = new Decimal(0);
  return rows.map((r) => {
    bal = bal.plus(r.amount);
    return { at: new Date(r.at).toISOString(), kind: r.kind as WalletEntry["kind"], amount: new Decimal(r.amount).toFixed(2), ref: r.ref, docId: r.doc_id == null ? null : Number(r.doc_id), docType: r.doc_type, method: r.method, account: r.account, note: r.note, balance: bal.toFixed(2),
      paymentId: r.payment_id == null ? null : Number(r.payment_id), methodId: r.method_id == null ? null : Number(r.method_id), accountId: r.account_id == null ? null : Number(r.account_id), locked: !!r.locked };
  });
}
