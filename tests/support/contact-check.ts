import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { contactLedger } from "../../src/lib/services/ledger";
import { glSql } from "../../src/lib/services/gl";
import { customerBalanceSql } from "../../src/lib/services/customer-balance";
import type { Tx } from "../../src/lib/services/stock";

/**
 * Contact books check (2026-12-06): for every contact with activity, the three places a contact's balance shows must
 * agree — the customer statement minus the supplier statement (ledger.ts contactLedger), the contact's ledger in the
 * books (gl.ts) and the customer balance the sale screen / POS / credit limit use (customer-balance.ts).
 *
 * The one planned difference: money an investor keeps for investments (locked or in a deal) moves off their customer
 * statement (it can't pay their bills) but stays on their ledger and in their customer balance, so the statement's
 * "investment" move rows are added back first.
 *
 * Module tests call it just before they roll back, so every flow they run (repairs, rentals, used phones, returns,
 * refunds, wallet, payroll…) is checked against the statements. Throws with every contact that disagrees.
 */
export async function expectContactBooks(tx: unknown) {
  const t = tx as Tx;
  const cs = await t.execute<{ id: number; bid: number; kind: string; ob: string; obt: string }>(sql`
    select c.id::int, c.business_id::int as bid, c.kind, c.opening_balance as ob, c.opening_balance_type as obt
      from contacts c
     where exists (select 1 from documents d where d.contact_id = c.id) or exists (select 1 from payments p where p.contact_id = c.id)
        or exists (select 1 from journal_lines l where l.dr_key like 'contact:' || c.id || ':%' or l.cr_key like 'contact:' || c.id || ':%')
        or exists (select 1 from investors i where i.contact_id = c.id) or c.opening_balance <> 0`);
  const gl = new Map<number, Decimal>();
  for (const bid of [...new Set(cs.map((c) => c.bid))]) {
    const rows = await t.execute<{ key: string; amt: string }>(sql`select key, sum(amt) as amt from ${glSql(bid)} g where key like 'contact:%' group by key`);
    for (const r of rows) gl.set(Number(r.key.slice(8)), new Decimal(r.amt));
  }
  const bad: string[] = [];
  for (const c of cs) {
    const ledger = (gl.get(c.id) ?? new Decimal(0)).plus(new Decimal(c.ob).mul(c.obt === "receivable" ? 1 : -1));
    let cust = new Decimal(0), kept = new Decimal(0), sup = new Decimal(0);
    if (c.kind !== "supplier") {
      const l = await contactLedger(t, c.id, "customer");
      cust = new Decimal(l.closing);
      for (const r of l.rows) if (r.kind === "investment" && r.paymentId == null) kept = kept.plus(r.debit || 0).minus(r.credit || 0);
    }
    if (c.kind !== "customer") sup = new Decimal((await contactLedger(t, c.id, "supplier")).closing);
    const statements = cust.minus(kept).minus(sup);
    const off = (a: Decimal, b: Decimal) => a.minus(b).abs().gte(0.01);
    if (off(statements, ledger)) bad.push(`contact ${c.id} (${c.kind}): statements ${statements.toFixed(2)} (customer ${cust.toFixed(2)}, kept for investments ${kept.toFixed(2)}, supplier ${sup.toFixed(2)}) ≠ ledger ${ledger.toFixed(2)}`);
    if (c.kind !== "supplier") {
      const bal = new Decimal((await t.execute<{ b: string }>(sql`select ${customerBalanceSql(c.id)} as b`))[0]!.b ?? 0);
      if (off(bal, cust.minus(kept))) bad.push(`contact ${c.id} (${c.kind}): customer balance ${bal.toFixed(2)} ≠ customer statement ${cust.minus(kept).toFixed(2)}`);
    }
  }
  if (bad.length) throw new Error(`Contact balances disagree:\n${bad.join("\n")}`);
}
