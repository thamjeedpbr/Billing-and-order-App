import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { saveAddresses } from "../src/lib/services/contact-addresses";
import { contactSchema } from "../src/lib/validation/contacts";
import type { Tx } from "../src/lib/services/stock";

/**
 * A rep's map pin lives on the customer's address. Saving the customer deletes and re-writes its staff address rows,
 * so a save that does not edit the pin (import, AI connector) must keep it, a form that clears it must clear it, and
 * a pin with no street address still needs a row. Rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

const form = (billing: Record<string, unknown>) => contactSchema.parse({
  kind: "customer", entityType: "individual", firstName: "Pin", mobile: "+919000077777",
  billing: { label: "Billing", ...billing }, shipping: { label: "Shipping", sameAsBilling: "on" },
});

run("customer save keeps the map pin", () => {
  it("keeps, moves and clears the pin as asked", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', 'T-Pin', '+919000077777') returning id`);
        const C = Number(c!.id);
        const pins = async () => (await tx.execute<{ lat: string | null; lng: string | null; line1: string | null }>(
          sql`select latitude::text as lat, longitude::text as lng, line_1 as line1 from contact_addresses where contact_id = ${C} order by id`)).map((r) => ({ ...r }));

        // A rep set the pin from a round; there was no street address.
        await tx.execute(sql`insert into contact_addresses (contact_id, label, latitude, longitude, is_default_billing) values (${C}, 'Billing', 10.0159, 76.3419, true)`);

        // An import / connector save with an address but no pin fields: pin kept, on the new billing row.
        await saveAddresses(tx as unknown as Tx, C, form({ line1: "Market Road", city: "Kochi" }));
        expect(await pins()).toEqual([{ lat: "10.0159000", lng: "76.3419000", line1: "Market Road" }]);

        // Same save with no address at all: the pin still needs a row to live on.
        await saveAddresses(tx as unknown as Tx, C, form({}));
        expect(await pins()).toEqual([{ lat: "10.0159000", lng: "76.3419000", line1: null }]);

        // The customer form moves it.
        await saveAddresses(tx as unknown as Tx, C, form({ line1: "Market Road", latitude: "10.5", longitude: "76.2" }));
        expect(await pins()).toEqual([{ lat: "10.5000000", lng: "76.2000000", line1: "Market Road" }]);

        // ...and clears it, which removes nothing else.
        await saveAddresses(tx as unknown as Tx, C, form({ line1: "Market Road", latitude: "", longitude: "" }));
        expect(await pins()).toEqual([{ lat: null, lng: null, line1: "Market Road" }]);

        // Half a point is refused.
        await expect(saveAddresses(tx as unknown as Tx, C, form({ latitude: "10.5", longitude: "" }))).rejects.toThrow(/both a latitude and a longitude/);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  });
});
