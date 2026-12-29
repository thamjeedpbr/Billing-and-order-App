import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { createContact, updateContact } from "../src/lib/services/contacts";

const h = vi.hoisted(() => ({ tx: null as unknown, session: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("@/lib/auth/session", async (orig) => {
  const get = async () => h.session as Session;
  return { ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {}, getSession: get, requireSession: get, requirePermission: get };
});
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));

const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

/** Who may choose a customer's price group (contact.customer.set_price_group). Rolled back. */
run("a customer's price group", () => {
  it("needs its own permission; without it the saved one stays", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!, bid = business.id;
        const user = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const as = (skip?: string) => { h.session = { user, business, permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => k !== skip)), denied: new Set(), locationIds: [] }; };
        const [a, b] = await tx.insert(schema.priceGroups).values([{ businessId: bid, name: `A${Math.random()}` }, { businessId: bid, name: `B${Math.random()}` }]).returning();
        const base = { kind: "customer", entityType: "individual", firstName: "Asha", mobile: "9847000111", gstType: "unregistered", openingBalance: "0", openingBalanceType: "receivable", billing: {}, shipping: { sameAsBilling: true } };
        const group = async (id: number) => (await tx.execute<{ g: string | null }>(sql`select price_group_id::text as g from contacts where id = ${id}`))[0]!.g;
        const KEY = "contact.customer.set_price_group";

        as();
        const made = await createContact({ ...base, priceGroupId: a!.id } as never);
        if (!made.ok) throw new Error(JSON.stringify(made.error));
        const id = made.data.id;
        expect(await group(id)).toBe(String(a!.id));

        as(KEY);
        expect(await updateContact(id, { ...base, firstName: "Asha R" })).toMatchObject({ ok: true }); // the locked field isn't sent
        expect(await group(id)).toBe(String(a!.id));
        expect(await updateContact(id, { ...base, priceGroupId: b!.id })).toMatchObject({ ok: false, error: { fieldErrors: { priceGroupId: [expect.stringContaining(KEY)] } } });
        expect((await createContact({ ...base, priceGroupId: b!.id } as never)).ok).toBe(false);
        const plain = await createContact({ ...base, firstName: "Ravi" } as never);
        expect(plain.ok && await group(plain.data.id)).toBe(null);

        as();
        expect(await updateContact(id, { ...base, priceGroupId: "" })).toMatchObject({ ok: true });
        expect(await group(id)).toBe(null);
        throw ROLLBACK;
      }).catch((e) => { if (e !== ROLLBACK) throw e; });
    } finally { await client.end(); }
  });
});
