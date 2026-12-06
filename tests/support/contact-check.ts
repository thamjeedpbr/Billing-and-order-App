import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { contactLedger } from "../../src/lib/services/ledger";
import { glSql } from "../../src/lib/services/gl";
import { customerBalanceSql } from "../../src/lib/services/customer-balance";
import type { Tx } from "../../src/lib/services/stock";
import { SYS, parseKey } from "../../src/lib/accounts/chart";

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
  await expectBooks(t, [...new Set(cs.map((c) => c.bid))]);
}

/**
 * The books (gl.ts), for every business with activity: each bill, return, expense, payment, advance and journal posts
 * a balanced entry (its rows sum to zero), so the trial balance and the Balance Sheet balance; nothing lands where no
 * ledger was found (an expense with no head, a ledger or key the chart doesn't know);
 * (money with no payment account is allowed — a bill's Card / UPI with none set up shows as "Cash / bank (no account
 * picked)", sale-post looseAccount; Suspense isn't checked: many tests insert bare bills with no contact to move stock,
 * which post there); and each payment account's balance (Money screen, account statement) is its ledger's balance.
 */
export async function expectBooks(tx: unknown, bids?: number[]) {
  const t = tx as Tx;
  const ids = bids ?? (await t.execute<{ id: number }>(sql`select id::int from businesses`)).map((b) => Number(b.id));
  const bad: string[] = [];
  for (const bid of ids) {
    const unbalanced = await t.execute<{ src: string; src_id: number; ref: string | null; note: string | null; amt: string }>(sql`
      select src, src_id, max(ref) as ref, max(note) as note, sum(amt) as amt from ${glSql(bid)} g group by src, src_id having abs(sum(amt)) >= 0.01`);
    for (const u of unbalanced) bad.push(`business ${bid}: ${u.src} #${u.src_id} (${u.ref ?? ""} ${u.note ?? ""}) is out by ${new Decimal(u.amt).toFixed(2)}`);
    const keys = await t.execute<{ key: string; n: number; srcs: string }>(sql`
      select key, count(*)::int as n, string_agg(distinct src || ' #' || coalesce(src_id::text, '?') || coalesce(' ' || note, ''), ', ') as srcs from ${glSql(bid)} g group by key`);
    const ledgerIds = new Set((await t.execute<{ id: number }>(sql`select id::int from ledgers where business_id = ${bid}`)).map((l) => Number(l.id)));
    for (const k of keys) {
      const p = parseKey(k.key);
      const why = k.key === "expense:none" ? "expense with no head"
        : p.kind === "sys" && !SYS[p.rest] ? "a system ledger the chart doesn't have" : p.kind === "ledger" && !ledgerIds.has(p.id!) ? "a ledger that doesn't exist"
        : !["contact", "account", "expense", "ledger", "staff", "tax", "sys"].includes(p.kind) ? "a key the chart can't read" : null;
      if (why) bad.push(`business ${bid}: ${k.key} — ${why}: ${k.srcs.slice(0, 300)}`);
    }
    const accounts = await t.execute<{ id: number; screen: string; gl: string }>(sql`
      select a.id::int,
             a.opening_balance + coalesce((select sum(case when p.direction = 'in' then p.amount else -p.amount end) from payments p where p.account_id = a.id and p.deleted_at is null), 0) as screen,
             a.opening_balance + coalesce((select sum(g.amt) from ${glSql(bid)} g where g.key = 'account:' || a.id), 0) as gl
        from payment_accounts a where a.business_id = ${bid}`);
    for (const a of accounts) if (new Decimal(a.screen).minus(a.gl).abs().gte(0.01)) bad.push(`business ${bid}: payment account ${a.id} shows ${new Decimal(a.screen).toFixed(2)} but its ledger ${new Decimal(a.gl).toFixed(2)}`);
  }
  if (bad.length) throw new Error(`Books disagree:\n${bad.join("\n")}`);
}
