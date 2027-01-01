import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { insertLines, type ComputedLine } from "../src/lib/services/documents";

const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

/** A bill on a price group keeps what it saved (modules/pricing.md "You saved"). Rolled back. */
run("price-group saving on a bill", () => {
  it("is kept with a price group and dropped without one", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const bid = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!.id;
        const user = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [product] = await tx.insert(schema.products).values({ businessId: bid, name: `P${Math.random()}`, sku: `GSP${Date.now()}`, unitId: (await tx.select().from(schema.units).where(eq(schema.units.businessId, bid)).limit(1))[0]!.id } as never).returning();
        const [item] = await tx.insert(schema.variations).values({ businessId: bid, productId: product!.id, name: "DEFAULT", sku: `GS${Date.now()}`, sellPriceInc: "60" } as never).returning();
        const [group] = await tx.insert(schema.priceGroups).values({ businessId: bid, name: `G${Math.random()}` }).returning();
        const [doc] = await tx.insert(schema.documents).values({ publicId: `gs${Date.now()}`, businessId: bid, type: "sale", status: "draft", docDate: new Date(), createdBy: user.id, priceGroupId: group!.id } as never).returning();
        const line = { lineNo: 1, variationId: item!.id, quantity: "2.0000", unitPriceInc: "50.0000", lineTotal: "100.0000" } as ComputedLine;
        const saved = async () => (await tx.execute<{ v: string | null }>(sql`select meta->>'groupSaving' as v from documents where id = ${doc!.id}`))[0]!.v;

        await insertLines(tx as never, bid, doc!.id, [line]);
        expect(await saved()).toBe("20.00");

        await tx.delete(schema.documentLines).where(eq(schema.documentLines.documentId, doc!.id));
        await tx.update(schema.documents).set({ priceGroupId: null }).where(eq(schema.documents.id, doc!.id));
        await insertLines(tx as never, bid, doc!.id, [line]);
        expect(await saved()).toBe(null);
        throw ROLLBACK;
      }).catch((e) => { if (e !== ROLLBACK) throw e; });
    } finally { await client.end(); }
  });
});
