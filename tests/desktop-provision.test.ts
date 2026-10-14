import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { provisionBusiness } from "../src/lib/services/provision";
import { nextNumber } from "../src/lib/services/numbering";

/** A desktop install's first business (docs/18 §3): every series carries the node code — INV/26-27/S1/0001. */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("desktop provisioning", () => {
  it("creates roles, defaults and node-coded series", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const [b] = await tx.insert(schema.businesses).values({ name: "T-Desktop", settings: { setup: "offline_hub", node: { code: "S1" } } }).returning();
        await provisionBusiness(tx as never, b!.id, { nodeCode: "S1" });
        await provisionBusiness(tx as never, b!.id, { nodeCode: "S1" }); // idempotent
        const roles = await tx.execute<{ name: string; is_system: boolean }>(sql`select name, is_system from roles where business_id = ${b!.id}`);
        expect(roles.some((r) => r.name === "Admin" && r.is_system)).toBe(true);
        const methods = await tx.execute<{ n: number }>(sql`select count(*)::int n from payment_methods where business_id = ${b!.id}`);
        expect(methods[0]!.n).toBeGreaterThan(0);
        const at = new Date("2026-10-14T06:00:00Z");
        expect(await nextNumber(tx as never, { businessId: b!.id, docType: "sale", now: at })).toBe("INV/26-27/S1/0001");
        expect(await nextNumber(tx as never, { businessId: b!.id, docType: "sale", now: at })).toBe("INV/26-27/S1/0002");
        expect(await nextNumber(tx as never, { businessId: b!.id, docType: "sale_return", now: at })).toBe("CN/26-27/S1/0001");
        expect(await nextNumber(tx as never, { businessId: b!.id, docType: "receipt_voucher", now: at })).toBe("RV/26-27/S1/0001");
        expect(await nextNumber(tx as never, { businessId: b!.id, docType: "token", now: at })).toBe("001");
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  }, 60_000);
});
