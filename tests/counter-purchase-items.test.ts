import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";

/**
 * Simple POS › Buy stock's item list (counter-purchase.ts): only stock-tracked items, and — when that leaves it empty —
 * whether matching items are there but don't track stock. One transaction, rolled back.
 */
const ctx = vi.hoisted(() => ({ db: null as unknown, session: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<object>()), getDb: async () => ctx.db }));
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<object>()), requireSession: async () => ctx.session }));
const { counterPurchaseItems, counterHasUntrackedItems } = await import("../src/lib/services/counter-purchase");

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("Buy stock item list", () => {
  it("tells untracked items apart from nothing found", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id;
        const user = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const session = { user, business, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [] } as unknown as Session;
        ctx.db = tx; ctx.session = session;
        const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
        const category = async (name: string, parent: number | null = null) =>
          Number((await tx.execute<{ id: number }>(sql`insert into categories (business_id, name, parent_id) values (${bid}, ${name}, ${parent}) returning id`))[0]!.id);
        const add = async (name: string, o: { tracked?: boolean; cat?: number; from?: number; hidden?: boolean; active?: boolean; barcode?: string } = {}) => {
          const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, category_id, stock_from_variation_id, not_for_selling, is_active)
            values (${bid}, ${name}, ${name}, ${unit!.id}, ${o.tracked ?? false}, ${o.cat ?? null}, ${o.from ?? null}, ${o.hidden ?? false}, ${o.active ?? true}) returning id`);
          const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, barcode, sell_price_inc) values (${bid}, ${p!.id}, ${name}, ${o.barcode ?? null}, 10) returning id`);
          return Number(v!.id);
        };
        const parent = await category("Zq Drinks"), sub = await category("Zq Juice", parent), other = await category("Zq Snacks");
        const tracked = await add("Zqtracked Rice", { tracked: true, cat: other });
        await add("Zqloose Tea", { cat: sub, barcode: "8901234567890" });
        await add("Zqcut Half", { from: tracked });
        await add("Zqhidden Service", { hidden: true });
        await add("Zqold Item", { active: false });

        expect((await counterPurchaseItems("Zqtracked")).map((r) => r.variationId)).toEqual([tracked]);
        expect(await counterHasUntrackedItems("Zqtracked")).toBe(false);
        // there, but not tracked: by name, by barcode (a scan) and by its category's parent
        expect(await counterPurchaseItems("Zqloose")).toEqual([]);
        expect(await counterHasUntrackedItems("Zqloose")).toBe(true);
        expect(await counterHasUntrackedItems("8901234567890")).toBe(true);
        expect(await counterPurchaseItems("", null, { categoryId: parent })).toEqual([]);
        expect(await counterHasUntrackedItems("", parent)).toBe(true);
        expect(await counterHasUntrackedItems("", other)).toBe(false);
        // tracking can't be switched on, or not for the counter, or no such item: plain "Nothing found"
        for (const q of ["Zqcut", "Zqhidden", "Zqold", "Zqnosuch"]) expect(await counterHasUntrackedItems(q), q).toBe(false);
        // without the permission nothing is told
        ctx.session = { ...session, permissions: new Set<string>() };
        expect(await counterHasUntrackedItems("Zqloose")).toBe(false);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  });
});
