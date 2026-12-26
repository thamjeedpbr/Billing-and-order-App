/**
 * Check the derived general ledger against DATABASE_URL (read-only), as the first business:
 *   pnpm gl:probe [from=YYYY-MM-DD] [to=YYYY-MM-DD]
 * Prints Σ debit = Σ credit, every ledger's balance, and each contact's GL balance vs its trade balance (statement).
 */
import "../src/lib/env/load";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import { describeLedgers, ledgerBalances } from "../src/lib/services/gl";
import { documentTotalsDrift } from "../src/lib/services/doc-check";
import type { Session } from "../src/lib/auth/session";

async function main() {
  const sp: Record<string, string> = {};
  for (const kv of process.argv.slice(2)) { const [k, v] = kv.split("="); if (k && v !== undefined) sp[k] = v; }
  const client = postgres(process.env.DATABASE_URL!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  const business = (await db.select().from(schema.businesses).limit(1))[0]!;
  const user = (await db.select().from(schema.users).where(eq(schema.users.businessId, business.id)).limit(1))[0]!;
  const session: Session = { user: { ...user, authUserId: user.authUserId ?? "" }, business, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set(), locationIds: [], start: { homeScreen: "auto", posUiMode: null } };

  const bals = await ledgerBalances(session, { from: sp.from ?? null, to: sp.to ?? null });
  const info = await describeLedgers(session, bals.map((b) => b.key), new Map(bals.map((b) => [b.key, b.closing])));
  let dr = new Decimal(0), cr = new Decimal(0);
  for (const b of bals) { if (b.closing.gt(0)) dr = dr.plus(b.closing); else cr = cr.minus(b.closing); }
  console.log(`Trial balance: Dr ${dr.toFixed(2)}  Cr ${cr.toFixed(2)}  diff ${dr.minus(cr).toFixed(2)}`);
  for (const b of bals.sort((a, c) => a.key.localeCompare(c.key))) {
    const i = info.get(b.key);
    console.log(`${b.key.padEnd(28)} ${(i?.name ?? "").padEnd(34)} ${(i?.group ?? "").padEnd(16)} ${b.closing.toFixed(2).padStart(14)}`);
  }
  // contacts: GL vs trade balance (customer side + supplier side, as the statement shows them)
  const rows = await db.execute<{ id: number; name: string; kind: string; trade: string }>(sql`
    select c.id, c.display_name as name, c.kind,
      ((case when c.opening_balance_type = 'receivable' then c.opening_balance else -c.opening_balance end)
       + coalesce((select sum(case when d.type = 'sale' and d.status = 'final' then d.grand_total when d.type = 'sale_return' and d.status = 'final' then -d.grand_total
                                  when d.type = 'purchase' and d.status in ('received','partially_received') then -d.grand_total when d.type = 'purchase_return' and d.status = 'final' then d.grand_total else 0 end)
                   from documents d where d.contact_id = c.id), 0)
       - coalesce((select sum(case when p.direction = 'in' then p.amount else -p.amount end) from payments p where p.contact_id = c.id and p.deleted_at is null
                   and p.ledger_key is null and p.transfer_id is null
                   and not exists (select 1 from payment_allocations ea join documents ed on ed.id = ea.document_id where ea.payment_id = p.id and ed.type = 'expense')), 0)
       + coalesce((select sum(case when l.dr_key like 'contact:' || c.id || ':%' then l.amount else -l.amount end) from journal_lines l join journals j on j.id = l.journal_id
                   where j.cancelled_at is null and (l.dr_key like 'contact:' || c.id || ':%' or l.cr_key like 'contact:' || c.id || ':%')), 0)
      )::text as trade
    from contacts c where c.business_id = ${business.id}`);
  let bad = 0;
  for (const r of rows) {
    const gl = bals.find((b) => b.key === `contact:${r.id}`)?.closing ?? new Decimal(0);
    if (!gl.minus(r.trade).abs().lte(0.01)) { bad++; console.log(`MISMATCH contact ${r.id} ${r.name}: GL ${gl.toFixed(2)} vs trade ${new Decimal(r.trade).toFixed(2)}`); }
  }
  console.log(`Contacts checked: ${rows.length}, mismatches: ${bad}`);

  // every cash / bank account: GL = opening + Σ in − Σ out of live payments (the Cash & bank book)
  const accs = await db.execute<{ id: number; name: string; book: string }>(sql`
    select a.id, a.name, (a.opening_balance + coalesce((select sum(case when p.direction = 'in' then p.amount else -p.amount end) from payments p where p.account_id = a.id and p.deleted_at is null), 0))::text as book
      from payment_accounts a where a.business_id = ${business.id}`);
  let badAcc = 0;
  for (const a of accs) { const gl = bals.find((b) => b.key === `account:${a.id}`)?.closing ?? new Decimal(0); if (!gl.minus(a.book).abs().lte(0.01)) { badAcc++; console.log(`MISMATCH account ${a.name}: GL ${gl.toFixed(2)} vs book ${a.book}`); } }
  console.log(`Accounts checked: ${accs.length}, mismatches: ${badAcc}`);

  // every expense head: GL = Σ (total − tax) of final expenses in that head
  const heads = await db.execute<{ id: number | null; v: string }>(sql`select expense_category_id as id, sum(grand_total - tax_amount)::text as v from documents where business_id = ${business.id} and type = 'expense' and status = 'final' and asset_ledger_id is null group by 1`); // assets bought are on their Fixed Assets ledger
  let badHead = 0;
  for (const h of heads) { const gl = bals.find((b) => b.key === (h.id == null ? "expense:none" : `expense:${h.id}`))?.closing ?? new Decimal(0); if (!gl.minus(h.v).abs().lte(0.01)) { badHead++; console.log(`MISMATCH expense head ${h.id}: GL ${gl.toFixed(2)} vs ${h.v}`); } }
  console.log(`Expense heads checked: ${heads.length}, mismatches: ${badHead}`);

  // sales side: Sales − Sales Return + charges + output tax + round off − discount allowed = Σ final sale totals − Σ final returns
  const [s1] = await db.execute<{ v: string }>(sql`select (coalesce(sum(case when type = 'sale' then grand_total else -grand_total end), 0))::text as v from documents where business_id = ${business.id} and type in ('sale', 'sale_return') and status = 'final'`);
  const k = (key: string) => bals.find((b) => b.key === key)?.closing ?? new Decimal(0);
  const outTax = bals.filter((b) => b.key.startsWith("tax:out:")).reduce((a, b) => a.plus(b.closing), new Decimal(0));
  const salesSide = k("sys:sales").plus(k("sys:sales_return")).plus(k("sys:charges_collected")).plus(outTax).neg().minus(k("sys:discount_allowed")).minus(k("sys:round_off").isNeg() ? new Decimal(0) : new Decimal(0));
  console.log(`Billed sales (net of returns): documents ${new Decimal(s1?.v ?? 0).toFixed(2)} · GL income side ${salesSide.toFixed(2)} (difference = round off ${k("sys:round_off").toFixed(2)})`);

  // money the books could not place
  const [odd] = await db.execute<{ no_acc: string; no_acc_amt: string; suspense: string; credit_m: string; sale_no_contact: string }>(sql`select
    (select count(*) from payments where business_id = ${business.id} and deleted_at is null and account_id is null)::text as no_acc,
    (select coalesce(sum(amount), 0) from payments where business_id = ${business.id} and deleted_at is null and account_id is null)::text as no_acc_amt,
    (select count(*) from payments p where p.business_id = ${business.id} and p.deleted_at is null and p.contact_id is null and p.ledger_key is null and p.transfer_id is null
       and not exists (select 1 from payment_allocations ea join documents ed on ed.id = ea.document_id where ea.payment_id = p.id and ed.type = 'expense'))::text as suspense,
    (select count(*) from payments p join payment_methods m on m.id = p.payment_method_id where p.business_id = ${business.id} and p.deleted_at is null and m.kind = 'credit')::text as credit_m,
    (select count(*) from documents where business_id = ${business.id} and type in ('sale', 'sale_return', 'purchase', 'purchase_return') and status not in ('cancelled', 'draft', 'ordered') and contact_id is null)::text as sale_no_contact`);
  console.log(`Payments with no cash/bank account: ${odd?.no_acc} (₹${odd?.no_acc_amt}) · unlinked (→ Suspense): ${odd?.suspense} · recorded with a 'credit' method: ${odd?.credit_m} · billed documents with no party: ${odd?.sale_no_contact}`);

  // journals / payments naming something that no longer exists
  const [orph] = await db.execute<{ n: string }>(sql`select count(*)::text as n from journal_lines l join journals j on j.id = l.journal_id where j.business_id = ${business.id} and j.cancelled_at is null and (
      (l.dr_key ~ '^ledger:' and not exists (select 1 from ledgers x where 'ledger:' || x.id = l.dr_key and x.deleted_at is null))
   or (l.cr_key ~ '^ledger:' and not exists (select 1 from ledgers x where 'ledger:' || x.id = l.cr_key and x.deleted_at is null)))`);
  console.log(`Journal rows on deleted ledgers: ${orph?.n}`);

  // bills whose header doesn't add up: grand total, tax breakup, lines (review M8)
  const docDrift = await documentTotalsDrift(db as never, business.id);
  console.log(`Bills that don't add up: ${docDrift.length}`);
  for (const r of docDrift.slice(0, 50)) console.log(`  #${r.id} ${r.type} ${r.doc_no ?? ""} ${r.check}: stored ${r.stored} expected ${r.expected}`);
  await client.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
