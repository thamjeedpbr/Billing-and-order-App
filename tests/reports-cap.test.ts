import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { receiveStock } from "../src/lib/services/stock";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { REPORTS } from "../src/lib/reports/registry";
import { canSee, readFilters, runReport } from "../src/lib/reports/run";
import { sumRows } from "../src/lib/reports/format";
import type { ReportResult } from "../src/lib/reports/types";

/**
 * Reports cut their rows at a screen cap (sql.ts capRows). The KPI tiles, the totals row and the row count must still
 * cover the whole window: every report and view is run twice — uncapped, then capped at one row — and the figures
 * must match. One transaction, rolled back.
 */
const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("reports past the row cap", () => {
  it("keep their totals, KPIs and count for the whole window", { timeout: 120000 }, async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx: Tx) => {
        h.tx = tx;
        const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
        const bid = business.id;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const [cat] = await tx.execute<{ id: number }>(sql`select id from expense_categories where business_id = ${bid} and deleted_at is null limit 1`);
        const modules = Object.fromEntries(REPORTS.filter((r) => r.module).map((r) => [r.module!, true]));
        const session = {
          user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30, enabledModules: { ...(business.enabledModules ?? {}), ...modules } },
          permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L],
        } as unknown as Session;
        const tag = `Cap${Date.now()}`;

        // three products in stock, four customers, two suppliers
        const items: Array<{ p: number; v: number }> = [];
        for (let i = 0; i < 3; i++) {
          const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${bid}, ${`${tag} item ${i}`}, ${`${tag}-${i}`}, ${unit!.id}, true) returning id`);
          const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, ${`${tag}-${i}`}, ${150 + i * 10}) returning id`);
          items.push({ p: Number(p!.id), v: Number(v!.id) });
        }
        const supplier = async (n: number) => Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'supplier', ${`${tag} supplier ${n}`}, ${`80000${String(Date.now()).slice(-5)}${n}`}) returning id`))[0]!.id);
        const suppliers = [await supplier(1), await supplier(2)];
        for (const [i, it] of items.entries()) {
          const [pd] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by, contact_id, doc_no, subtotal, grand_total)
            values (${`${tag}p${i}`}, ${bid}, ${L}, 'purchase', 'received', now() - interval '3 days', ${userRow.id}, ${suppliers[i % 2]!}, ${`${tag}-P${i}`}, ${1000 + i}, ${1000 + i}) returning id`);
          const [pl] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity, unit_price_exc, line_total) values (${pd!.id}, 1, ${it.p}, ${it.v}, 20, ${50 + i}, ${1000 + i}) returning id`);
          await receiveStock(tx, { businessId: bid, locationId: L, variationId: it.v, productId: it.p, createdBy: userRow.id, type: "purchase", qty: 20, unitCost: 50 + i, documentId: Number(pd!.id), documentLineId: Number(pl!.id), movedAt: new Date(Date.now() - 3 * 86400000) });
        }
        const customers: number[] = [];
        for (let i = 0; i < 4; i++) customers.push(Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', ${`${tag} customer ${i}`}, ${`90000${String(Date.now()).slice(-5)}${i}`}) returning id`))[0]!.id));

        // six sales over the customers and items, some paid, some due
        for (let i = 0; i < 6; i++) {
          await saveSaleTx(tx, session, saleSchema.parse({
            id: null, status: "final", subType: i % 2 ? "pos" : "invoice", contactId: customers[i % 4]!, locationId: L, docDate: null,
            lines: [{ variationId: items[i % 3]!.v, quantity: 1 + (i % 3), unitPrice: 150 + i, priceMode: "inclusive" }, { variationId: items[(i + 1) % 3]!.v, quantity: 1, unitPrice: 120, priceMode: "inclusive" }],
            payments: i % 3 === 2 ? [] : [{ paymentMethodId: Number(cash!.id), accountId: null, amount: 100 + i }],
          }));
        }
        // a lane round over three of the customers (lane report: collections list the latest few, totals are the window's)
        const [lane] = await tx.execute<{ id: number }>(sql`insert into lanes (business_id, name) values (${bid}, ${`${tag} lane`}) returning id`);
        for (const c of customers.slice(0, 3)) await tx.execute(sql`insert into lane_stops (lane_id, contact_id) values (${lane!.id}, ${c})`);
        // three expenses
        if (cat) for (let i = 0; i < 3; i++) {
          await tx.execute(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by, doc_no, expense_category_id, subtotal, grand_total)
            values (${`${tag}e${i}`}, ${bid}, ${L}, 'expense', 'final', now() - interval '1 day', ${userRow.id}, ${`${tag}-E${i}`}, ${cat.id}, ${40 + i}, ${40 + i})`);
        }

        const totalsOf = (r: ReportResult) => r.totals === null ? null : (r.totals ?? sumRows(r.columns, r.rows));
        let compared = 0;
        const failures: string[] = [];
        for (const def of REPORTS) {
          if (!def.run || !canSee(session, def)) continue;
          const params = await (def.params?.(session) ?? Promise.resolve([]));
          const views = def.views?.length ? def.views.map((v) => v.value) : [""];
          const groupBys = params.find((p) => p.key === "groupBy")?.options.map((o) => o.value) ?? [""];
          for (const view of views) for (const groupBy of groupBys) {
            const sp = { range: def.ranges && !def.ranges.includes("all") ? "month" : "all", ...(view ? { view } : {}), ...(groupBy ? { groupBy } : {}) };
            const f = readFilters(session, def, sp, params);
            const label = `${def.slug}${view ? `/${view}` : ""}${groupBy ? `/${groupBy}` : ""}`;
            let full: ReportResult, cut: ReportResult;
            try {
              full = await tx.transaction(async () => runReport(session, def, { ...f, rowCap: 1_000_000 }));
              cut = await tx.transaction(async () => runReport(session, def, { ...f, rowCap: 1 }));
            } catch (e) { failures.push(`${label}: ${(e as Error).message.slice(0, 200)}`); continue; }
            if (!cut.truncated) continue;
            compared++;
            if (cut.count !== full.rows.length) failures.push(`${label}: count ${cut.count} ≠ ${full.rows.length}`);
            if (JSON.stringify(cut.kpis) !== JSON.stringify(full.kpis)) failures.push(`${label}: kpis ${JSON.stringify(cut.kpis)} ≠ ${JSON.stringify(full.kpis)}`);
            const [a, b] = [totalsOf(cut), totalsOf(full)];
            const num = (t: typeof a) => t && Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v == null || v === "" || isNaN(Number(v)) ? v : Number(v).toFixed(2)]));
            if (JSON.stringify(num(a)) !== JSON.stringify(num(b))) failures.push(`${label}: totals ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
          }
        }
        expect(failures).toEqual([]);
        expect(compared).toBeGreaterThan(20); // enough reports had more than one row to cut
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  });
});
