import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { posCatalog, posItemsAction } from "../src/lib/services/sales";
import { emptyGrid, lookupKey, settleRestored } from "../src/components/pos/catalogue-lookup";
import type { Line } from "../src/components/pos/types";

const h = vi.hoisted(() => ({ tx: null as unknown, session: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("@/lib/auth/session", async (orig) => {
  const get = async () => h.session as Session;
  return { ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {}, getSession: get, requireSession: get, requirePermission: get };
});

const line = (variationId: number, unitPrice = 10): Line => ({
  key: `k${variationId}`, variationId, name: `Item ${variationId}`, sku: `S${variationId}`, unit: "pc", quantity: 1, unitPrice, discountType: "", discountValue: 0,
  taxCategoryId: null, taxRate: 0, soldByWeight: false, requiresProcessing: false, note: "",
});

describe("a cart brought back after a reload, with items the page did not carry", () => {
  const saved = [line(1), line(900), line(901)];
  const base = { asked: new Set([900, 901]), saved, keepAll: false, reprice: false };

  it("keeps what is still sold and drops only what the server says is not", () => {
    expect(settleRestored(saved, { ...base, prices: new Map([[900, 12]]) })).toEqual([line(1), line(900)]);
  });
  it("never takes a line from a kept bill or an open order", () => {
    expect(settleRestored(saved, { ...base, prices: new Map(), keepAll: true })).toEqual(saved);
  });
  it("leaves alone what was added while the server was asked", () => {
    expect(settleRestored([...saved, line(950)], { ...base, prices: new Map() })).toEqual([line(1), line(950)]);
  });
  it("re-prices for another price group, but not a rate the cashier has changed since", () => {
    const now = [line(1), line(900), line(901, 7)];
    expect(settleRestored(now, { ...base, prices: new Map([[900, 12], [901, 12]]), reprice: true }).map((l) => l.unitPrice)).toEqual([10, 12, 7]);
  });
});

describe("what an empty grid says", () => {
  it("looks up 2+ letters, else the category", () => {
    expect([lookupKey(" Rice ", 5), lookupKey("r", 5), lookupKey("r", null), lookupKey("", "featured")]).toEqual(["q:rice", "c:5", null, null]);
  });
  it("stops saying it is looking once the server has answered", () => {
    expect(emptyGrid({ more: true, looking: true, q: "zz" })).toBe("looking");
    expect(emptyGrid({ more: true, looking: false, q: "zz" })).toBe("none");
    expect(emptyGrid({ more: true, looking: false, q: "z" })).toBe("hint");
    expect(emptyGrid({ more: false, looking: false, q: "z" })).toBe("none");
  });
});

const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

/** More than 500 items: the page carries the first 500, the rest come by id. Rolled back. */
run("posItemsAction by ids", () => {
  it("finds items past the page's 500; not those no longer sold or another business's", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!, bid = business.id;
        const user = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const loc = (await tx.query.locations.findFirst({ where: (l, { eq }) => eq(l.businessId, bid) }))!;
        h.session = { user, business, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set(), locationIds: [loc.id] };
        const unit = (await tx.query.units.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const tag = `zz${Math.random().toString(36).slice(2, 8)}`;
        const products = await tx.insert(schema.products).values(Array.from({ length: 520 }, (_, i) => ({ businessId: bid, name: `${tag} ${String(i).padStart(4, "0")}`, sku: `${tag}-${i}`, unitId: unit.id }))).returning({ id: schema.products.id });
        const vars = await tx.insert(schema.variations).values(products.map((p, i) => ({ businessId: bid, productId: p.id, name: "DEFAULT", sku: `${tag}-${i}`, sellPriceInc: "10" }))).returning({ id: schema.variations.id });
        const last = vars[519]!.id, off = vars[518]!.id;
        await tx.update(schema.variations).set({ isActive: false }).where(eq(schema.variations.id, off));

        const page = await posCatalog(h.session as Session, loc.id);
        expect(page.more).toBe(true);
        expect(page.items.some((i) => i.variationId === last)).toBe(false);
        expect((await posItemsAction(loc.id, { ids: [last, off] })).map((i) => i.variationId)).toEqual([last]);
        expect(await posItemsAction(loc.id, { ids: [] })).toEqual([]);

        h.session = { ...(h.session as Session), business: { ...business, id: -1 } };
        expect(await posItemsAction(loc.id, { ids: [last] })).toEqual([]);
        throw ROLLBACK;
      }).catch((e) => { if (e !== ROLLBACK) throw e; });
    } finally { await client.end(); }
  });
});
