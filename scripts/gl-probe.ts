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
import type { Session } from "../src/lib/auth/session";

async function main() {
  const sp: Record<string, string> = {};
  for (const kv of process.argv.slice(2)) { const [k, v] = kv.split("="); if (k && v !== undefined) sp[k] = v; }
  const client = postgres(process.env.DATABASE_URL!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  const business = (await db.select().from(schema.businesses).limit(1))[0]!;
  const user = (await db.select().from(schema.users).where(eq(schema.users.businessId, business.id)).limit(1))[0]!;
  const session: Session = { user, business, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set(), locationIds: [] };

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
  await client.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
