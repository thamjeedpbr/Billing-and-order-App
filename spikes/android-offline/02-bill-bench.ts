/**
 * A0 spike, step 2: how long does one bill take on this database? Uses the app's own posting code
 * (services/sale-post.ts saveSaleTx: bill number under a row lock, FIFO stock issue, ledger guards, payment) — one
 * committed transaction per bill, as at the counter. Needs a migrated + seeded database (01-migrate.ts, pnpm db:seed).
 *
 *   SPIKE_DB=postgres://…@127.0.0.1:<port>/<db> [BILLS=60] \
 *     pnpm exec tsx --tsconfig tsconfig.probe.json spikes/android-offline/02-bill-bench.ts      (from the repo root)
 */
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../../src/lib/db/schema";
import { PERMISSIONS } from "../../src/lib/auth/permissions";
import type { Session } from "../../src/lib/auth/session";
import { receiveStock } from "../../src/lib/services/stock";
import { saveSaleTx, saleSchema } from "../../src/lib/services/sale-post";

const url = process.env.SPIKE_DB;
if (!url || !/@127\.0\.0\.1:/.test(url)) throw new Error("SPIKE_DB must be a throwaway database on 127.0.0.1");
const BILLS = Number(process.env.BILLS ?? 60);
const ITEMS = 3; // lines per bill

async function main(url: string) {
  // one connection, like the tablet's server would use
  const client = postgres(url, { prepare: false, max: 1, onnotice: () => {} });
  const db = drizzle(client, { schema, casing: "snake_case" });
  const tag = Date.now().toString(36);

  const business = (await db.select().from(schema.businesses).limit(1))[0]!;
  const [loc] = await db.execute<{ id: number }>(sql`select id from locations where business_id = ${business.id} and deleted_at is null order by id limit 1`);
  const user = (await db.execute<{ id: number }>(sql`select id from users where business_id = ${business.id} order by id limit 1`))[0]!;
  const userRow = (await db.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
  const [unit] = await db.execute<{ id: number }>(sql`select id from units where business_id = ${business.id} limit 1`);
  const [cash] = await db.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${business.id} and kind = 'cash' and deleted_at is null limit 1`);
  const L = Number(loc!.id);
  const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;

  // three stocked products and a customer
  const items: Array<{ v: number }> = [];
  await db.transaction(async (tx) => {
    const [pd] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"bench" + tag}, ${business.id}, ${L}, 'purchase', 'received', now(), ${user.id}) returning id`);
    for (let i = 0; i < ITEMS; i++) {
      const sku = `B-${tag}-${i}`;
      const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, ${"Bench " + sku}, ${sku}, ${unit!.id}, true) returning id`);
      const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, ${sku}, 150) returning id`);
      const [pl] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${pd!.id}, ${i + 1}, ${p!.id}, ${v!.id}, 100000) returning id`);
      await receiveStock(tx, { businessId: business.id, locationId: L, variationId: Number(v!.id), productId: Number(p!.id), createdBy: Number(user.id), type: "purchase", qty: 100000, unitCost: 100, documentId: Number(pd!.id), documentLineId: Number(pl!.id), movedAt: new Date() });
      items.push({ v: Number(v!.id) });
    }
  });
  const [cust] = await db.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', ${"Bench " + tag}, ${"9" + String(Date.now()).slice(-9)}) returning id`);

  const bill = () => saleSchema.parse({
    id: null, status: "final", subType: "invoice", contactId: Number(cust!.id), locationId: L, docDate: null,
    lines: items.map((it) => ({ variationId: it.v, quantity: 2, unitPrice: 150, priceMode: "inclusive" })),
    payments: [{ paymentMethodId: Number(cash!.id), accountId: null, amount: 150 * 2 * ITEMS }],
  });

  const times: number[] = [];
  let last = "";
  for (let i = 0; i < BILLS + 5; i++) {
    const t0 = performance.now();
    const saved = await db.transaction((tx) => saveSaleTx(tx, session, bill()));
    const ms = performance.now() - t0;
    if (i >= 5) times.push(ms); // the first five warm the caches
    if (i === BILLS + 4) last = (await db.execute<{ doc_no: string }>(sql`select doc_no from documents where id = ${saved.id}`))[0]!.doc_no;
  }
  times.sort((a, b) => a - b);
  const at = (q: number) => Math.round(times[Math.min(times.length - 1, Math.floor(times.length * q))]! * 10) / 10;
  const [v] = await client`select version() as v`;
  const [n] = await client`select (select count(*)::int from documents where type = 'sale') as bills, (select count(*)::int from stock_movements) as moves`;
  console.log(JSON.stringify({ db: String(v!.v).split(" on ")[0], bills: BILLS, linesPerBill: ITEMS, medianMs: at(0.5), p95Ms: at(0.95), maxMs: at(1), lastBillNo: last, ...n }, null, 2));
  await client.end();
}
main(url).catch((e) => { console.error("FAILED:", e); process.exit(1); });
