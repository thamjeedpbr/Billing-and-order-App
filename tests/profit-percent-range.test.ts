import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { importProducts, importOptionsSchema } from "../src/lib/services/product-import";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/** variations.profit_percent is derived from the prices, so a big margin (cost 0.30, price 999) must save. Needs TEST_DATABASE_URL. */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("profit % of any size", () => {
  it("imports a product whose margin is far over 999 %", { timeout: 60000 }, async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
        const [loc] = await tx.execute<{ id: number }>(sql`select id::int from locations where business_id = ${business.id} and deleted_at is null order by id limit 1`);
        const [usr] = await tx.execute<{ id: number }>(sql`select id::int from users where business_id = ${business.id} order by id limit 1`);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(usr!.id)) }))!;
        const L = Number(loc!.id);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const [unit] = await tx.execute<{ name: string }>(sql`select name from units where business_id = ${business.id} and deleted_at is null limit 1`);
        const tag = String(Math.floor(Math.random() * 1e8));
        const r = await importProducts(tx as unknown as Tx, session, [{ name: "Big margin " + tag, sku: "BM" + tag, unit: unit!.name, purchase_price: "0.30", selling_price: "999" }], importOptionsSchema.parse({ locationId: null }));
        expect(r).toMatchObject({ create: 1, errors: 0 });
        const [v] = await tx.execute<{ pp: string }>(sql`select profit_percent::text as pp from variations where business_id = ${business.id} and sku = ${"BM" + tag}`);
        expect(Number(v!.pp)).toBeGreaterThan(300000 - 1);
        throw ROLLBACK;
      }).catch((e) => { if (e !== ROLLBACK) throw e; });
    } finally { await client.end(); }
  });
});
