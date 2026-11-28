import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import { ulid } from "ulid";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { assertAccountsMine, assertMyLocation, inMyLocations, myLocationsSql, seesAllBranches } from "../src/lib/auth/locations";
import { cancelSaleTx } from "../src/lib/services/sale-post";

/**
 * Branch access (lib/auth/locations.ts): a user assigned to one shop can't act on another shop's records by id, nor
 * post money into another shop's account; `location.access_all` lifts it. One transaction, rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

describe("branch access rules", () => {
  const base = { permissions: new Set<string>(["sale.cancel"]), denied: new Set<string>(), business: { enabledModules: {} }, locationIds: [1] } as unknown as Session;
  const all = { ...base, permissions: new Set<string>(["location.access_all"]) } as unknown as Session;
  it("own shop, another shop, no shop, all shops", () => {
    expect(inMyLocations(base, 1)).toBe(true);
    expect(inMyLocations(base, 2)).toBe(false);
    expect(inMyLocations(base, null)).toBe(true); // business-wide rows stay open
    expect(inMyLocations(all, 2)).toBe(true);
    expect(() => assertMyLocation(base, 2, "Not found")).toThrow("Not found");
    expect(seesAllBranches(base)).toBe(false);
    expect(seesAllBranches(all)).toBe(true);
  });
});

run("branch access against the database", () => {
  it("refuses another shop's bill and account, allows with access to all shops", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id;
        const [a] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const [b] = await tx.execute<{ id: number }>(sql`insert into locations (business_id, name) values (${bid}, 'T-Branch B') returning id`);
        const A = Number(a!.id), B = Number(b!.id);
        const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`))[0]!;
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
        const keys = PERMISSIONS.map((p) => p.key).filter((k) => k !== "location.access_all" && k !== "report.view_all_locations");
        const shopA = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(keys), denied: new Set<string>(), locationIds: [A] } as unknown as Session;
        const boss = { ...shopA, permissions: new Set(PERMISSIONS.map((p) => p.key)) } as unknown as Session;

        // a parked bill at shop B: shop A's cashier can't cancel it by id; someone with every shop can
        const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, type, status, doc_date, created_by, location_id)
          values (${ulid()}, ${bid}, 'sale', 'draft', now(), ${user.id}, ${B}) returning id`);
        await expect(cancelSaleTx(tx as never, shopA, Number(d!.id), "test")).rejects.toThrow(/Not found/);
        await cancelSaleTx(tx as never, boss, Number(d!.id), "test");
        const [after] = await tx.execute<{ status: string }>(sql`select status from documents where id = ${d!.id}`);
        expect(after!.status).toBe("cancelled");

        // money into shop B's cash account is refused for shop A; a shared account (no shop) is fine
        const [accB] = await tx.execute<{ id: number }>(sql`insert into payment_accounts (business_id, name, location_id) values (${bid}, 'T-Cash B', ${B}) returning id`);
        const [shared] = await tx.execute<{ id: number }>(sql`insert into payment_accounts (business_id, name) values (${bid}, 'T-Bank') returning id`);
        await expect(assertAccountsMine(tx as never, shopA, [Number(accB!.id)])).rejects.toThrow(/another shop/);
        await assertAccountsMine(tx as never, shopA, [Number(shared!.id), null]);
        await assertAccountsMine(tx as never, boss, [Number(accB!.id)]);

        // list scoping: shop A sees its own rows and business-wide rows, not shop B's
        const seen = await tx.execute<{ id: number }>(sql`select id from payment_accounts pa where business_id = ${bid} and name like 'T-%' and ${myLocationsSql(shopA, "pa.location_id")} order by id`);
        expect(seen.map((r) => Number(r.id))).toEqual([Number(shared!.id)]);

        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  });
});
