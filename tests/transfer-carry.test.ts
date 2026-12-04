import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { receiveStock, stockDrift, type Tx } from "../src/lib/services/stock";
import { inTransitValue } from "../src/lib/services/stock-value";
import { createTransfer, receiveTransfer } from "../src/lib/services/inventory";

/**
 * Review M10: a transfer carries each batch across at its own cost, lot and expiry (no averaging), the transport charge
 * is not added to stock, goods on the road count as stock, and a short receipt is a visible loss. Real actions, rolled back.
 */
const h = vi.hoisted(() => ({ tx: null as unknown, session: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("@/lib/auth/session", async (orig) => {
  const m = await orig<typeof import("../src/lib/auth/session")>();
  const get = async () => h.session as Session;
  return { ...m, assertServerSession: () => {}, getSession: get, requireSession: get, requirePermission: async (key: string, ctx?: { locationId?: number }) => {
    if (!m.can(h.session as Session, key, ctx)) throw new m.ForbiddenError(key);
    return h.session as Session;
  } };
});
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
type R<T> = { ok: true; data: T } | { ok: false; error: { message: string } };
function ok<T>(r: R<T>): T { if (!r.ok) throw new Error(`action failed: ${r.error.message}`); return r.data; }

run("stock transfer carries batches", () => {
  it("keeps cost and lot per batch, counts goods in transit, shows the shortfall", { timeout: 60000 }, async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx: Tx) => {
        h.tx = tx;
        const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
        const bid = business.id;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const [loc2] = await tx.execute<{ id: number }>(sql`insert into locations (business_id, code, name) values (${bid}, ${"T" + Math.floor(Math.random() * 1e6)}, 'T-branch') returning id`);
        const L1 = Number(loc!.id), L2 = Number(loc2!.id);
        const [u] = await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`);
        const user = (await tx.query.users.findFirst({ where: (x, { eq }) => eq(x.id, Number(u!.id)) }))!;
        h.session = { user, business: { ...business, timeZone: business.timeZone ?? "Asia/Kolkata" }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L1, L2] } as unknown as Session;
        const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id) values (${bid}, 'T-tr', 'T-TR', ${unit!.id}) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku) values (${bid}, ${p!.id}, 'T-TR') returning id`);
        const V = Number(v!.id), P = Number(p!.id);
        const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${bid}, ${L1}, 'opening_stock', 'final', now() - interval '1 day', ${user.id}) returning id`);
        const [ln] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${P}, ${V}, 10) returning id`);
        const at = { businessId: bid, locationId: L1, variationId: V, productId: P, createdBy: user.id, documentId: Number(d!.id), documentLineId: Number(ln!.id), movedAt: new Date(Date.now() - 86400000) };
        await receiveStock(tx, { ...at, type: "opening", qty: 5, unitCost: 10, batch: { lotNumber: "A", expiryDate: "2030-01-01" } });
        await receiveStock(tx, { ...at, type: "opening", qty: 5, unitCost: 20, batch: { lotNumber: "B", expiryDate: "2031-01-01" } });

        const today = new Date().toISOString().slice(0, 10);
        const tr = ok(await createTransfer({ fromLocationId: L1, toLocationId: L2, docDate: today, shippingCharges: 50, send: true, lines: [{ variationId: V, quantity: 8, layerId: null }] }) as R<{ id: number }>);
        // on the road: 5 × 10 + 3 × 20 = 110 is still stock
        const transit = async () => Number((await tx.execute<{ v: string }>(sql`select ${inTransitValue(bid, (c) => sql`${c} <= now() + interval '1 hour'`)}::text as v`))[0]!.v);
        expect(await transit()).toBe(110);

        const [line] = await tx.execute<{ id: number }>(sql`select id from document_lines where document_id = ${tr.id}`);
        ok(await receiveTransfer({ id: tr.id, lines: [{ lineId: Number(line!.id), quantity: 6, reason: "2 broken" }] }) as R<{ ok: boolean }>);
        expect(await transit()).toBe(0);
        // two batches at the branch, each at its own cost and lot; no transport in the cost
        const lay = await tx.execute<{ cost: string; q: string; lot: string }>(sql`select unit_cost::text cost, qty_remaining::text q, lot_number lot from stock_layers where variation_id = ${V} and location_id = ${L2} order by id`);
        expect(lay.map((r) => [Number(r.cost), Number(r.q), r.lot])).toEqual([[10, 5, "A"], [20, 1, "B"]]);
        // the shortfall: 2 × 20 sent and not received
        const [loss] = await tx.execute<{ v: string }>(sql`select coalesce(sum(-(quantity * unit_cost)), 0)::text v from stock_movements where document_id = ${tr.id}`);
        expect(Number(loss!.v)).toBe(40);
        const [doc] = await tx.execute<{ status: string; carried: string }>(sql`select status, meta->>'carriedLayers' carried from documents where id = ${tr.id}`);
        expect(doc).toEqual({ status: "partially_received", carried: "true" });
        expect(await stockDrift(tx, bid, [{ variationId: V, locationId: L1 }, { variationId: V, locationId: L2 }])).toEqual([]);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  });
});
