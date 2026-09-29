import "server-only";
import { sql, type SQLWrapper } from "drizzle-orm";
import Decimal from "decimal.js";
import type { Tx } from "./stock";

/**
 * A customer's account balance — the same figure as the closing balance of their statement (ledger.ts contactLedger):
 * opening balance + billed invoices − credit notes − money received + money paid back (refunds). Positive = they owe
 * us; negative = we hold their money (an advance, or an order paid ahead). Payments that settled an expense are not
 * trade with the customer, as on the statement.
 *
 * Used for "Outstanding due" on the sale screen / POS and for the credit-limit check, so an advance or a payment
 * against the opening balance counts (summing only unpaid invoices missed both).
 */
export const customerBalanceSql = (contactId: SQLWrapper | number) => sql`(
  coalesce((select case when c.opening_balance_type = 'receivable' then c.opening_balance else -c.opening_balance end from contacts c where c.id = ${contactId}), 0)
  + coalesce((select sum(case when d.type = 'sale' then d.grand_total else -d.grand_total end) from documents d
      where d.contact_id = ${contactId} and d.type in ('sale', 'sale_return') and d.status = 'final'), 0)
  - coalesce((select sum(case when p.direction = 'in' then p.amount else -p.amount end) from payments p
      where p.contact_id = ${contactId} and p.deleted_at is null
        and not exists (select 1 from payment_allocations ea join documents ed on ed.id = ea.document_id where ea.payment_id = p.id and ed.type = 'expense')), 0)
)`;

/**
 * Customer wallet = their advances: money received and not set against any bill (or the opening balance), less
 * refunds that were not paid out against a credit note. Credit notes are not in it (they refund / settle on their own).
 * Same money settle-post heldForContact treats as held, without the credit notes.
 */
export async function walletBalance(db: Tx, contactId: number) {
  const [r] = await db.execute<{ w: string }>(sql`select
    coalesce((select sum(p.amount - p.opening_amount - coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0)) from payments p
      where p.contact_id = ${contactId} and p.deleted_at is null and p.direction = 'in' and not p.is_refund), 0)
    - coalesce((select sum(p.amount - coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0)) from payments p
      where p.contact_id = ${contactId} and p.deleted_at is null and p.direction = 'out' and p.is_refund), 0) as w`);
  return Decimal.max(new Decimal(r?.w ?? 0), 0);
}

/**
 * Pay part of a bill from the wallet: set the customer's advance payments against it, oldest first. No new money is
 * recorded (cash / bank books and the register do not change) — only which bill the earlier payment is set against.
 * Capped at the wallet and at what the bill still owes; returns what was applied. Caller refreshes the bill's paid total.
 */
export async function spendWallet(tx: Tx, contactId: number, docId: number, want: Decimal.Value) {
  const [doc] = await tx.execute<{ due: string }>(sql`select greatest(grand_total - paid_total, 0) as due from documents where id = ${docId} for update`);
  let left = Decimal.min(new Decimal(want), await walletBalance(tx, contactId), new Decimal(doc?.due ?? 0));
  const applied = left;
  if (left.lte(0.004)) return new Decimal(0);
  const pays = await tx.execute<{ id: number; free: string }>(sql`
    select p.id, (p.amount - p.opening_amount - coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0)) as free
    from payments p where p.contact_id = ${contactId} and p.deleted_at is null and p.direction = 'in' and not p.is_refund
    order by p.paid_at, p.id for update`);
  for (const p of pays) {
    if (left.lte(0.004)) break;
    const take = Decimal.min(new Decimal(p.free), left);
    if (take.lte(0.004)) continue;
    await tx.execute(sql`insert into payment_allocations (payment_id, document_id, amount) values (${p.id}, ${docId}, ${take.toFixed(4)})
      on conflict (payment_id, document_id) do update set amount = payment_allocations.amount + excluded.amount`);
    left = left.minus(take);
  }
  return applied.minus(left);
}
