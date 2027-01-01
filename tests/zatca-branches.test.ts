import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { seedTaxPreset } from "../src/lib/services/seed-defaults";
import { addressProblems, retireUnitsTx, sellerOfUnit, unitSellerOf, unitSellerProblems, saveShopZatcaAddress, sellerAddressFor, shopAddress, unitForShop, zatcaExpiring, zatcaOverview, zatcaSettings } from "../src/lib/services/zatca";
import { seal } from "../src/lib/db/secret-box";
import { countryByCode } from "../src/lib/countries";
import { newPrivateKey, keyToHex } from "../src/lib/zatca/csr";
import { FIRST_PIH } from "../src/lib/zatca/ubl";
import { testCertificate } from "./zatca-fixtures";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/**
 * ZATCA per shop (docs/modules/tax-and-invoice-templates.md §ZATCA Phase 2 › Per shop): each shop with its own unit
 * signs on it, in its own chain, with its own national address; a shop without one signs on the business-wide unit;
 * setting a shop up again retires only that shop's unit; certificates near their end are listed. One rolled-back transaction.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

describe("shop addresses", () => {
  const z = zatcaSettings({ zatca: { street: "King Fahd Road", building: "1234", district: "Al Olaya", city: "Riyadh", postalZone: "12345" } });
  it("a complete shop address wins, an incomplete or empty one falls back to the business's", () => {
    const jeddah = { street: "Tahlia St", building: "5678", district: "Al Andalus", city: "Jeddah", postalZone: "23326", additional: "" };
    expect(sellerAddressFor(z, jeddah).city).toBe("Jeddah");
    expect(sellerAddressFor(z, { ...jeddah, building: "56" }).city).toBe("Riyadh");
    expect(sellerAddressFor(z, {}).city).toBe("Riyadh");
    expect(addressProblems(shopAddress({ street: "x", building: "12", district: "d", city: "c", postalZone: "1" }))).toEqual(["building number (4 digits)", "postal code (5 digits)"]);
  });
  it("a device's own company and branch details win over the business's; incomplete ones are named per field", () => {
    const biz = { name: "Biz Trading", taxNumber1: "310122393500003" };
    expect(sellerOfUnit(null, biz, z, {})).toMatchObject({ name: "Biz Trading", vatNumber: "310122393500003", address: { city: "Riyadh" } });
    const own = unitSellerOf({ name: " Branch Co ", vatNumber: "300000000000003", crn: "1010101010", industry: "Food", address: { street: "S", building: "1111", district: "D", city: "Jeddah", postalZone: "22222" } })!;
    expect(sellerOfUnit(own, biz, z, {})).toMatchObject({ name: "Branch Co", vatNumber: "300000000000003", address: { city: "Jeddah" } });
    expect(unitSellerOf({ name: "x" })).toBeNull(); // no VAT number: not stored details, the business's apply
    expect(unitSellerProblems(own)).toEqual({});
    expect(Object.keys(unitSellerProblems({ ...own, name: "", vatNumber: "123", crn: "12", address: { ...own.address, building: "1", postalZone: "", additional: "12" } })).sort())
      .toEqual(["additional", "building", "crn", "postalZone", "sellerName", "vatNumber"]);
  });
});

run("ZATCA per shop", () => {
  it("each shop signs on its own unit and chain, with its own address", async () => {
    process.env.DB_CRED_KEY ||= btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const bid = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!.id;
        await tx.execute(sql`select id from number_sequences where business_id = ${bid} order by id for update`);
        const SA = countryByCode("SA")!.id, VATNO = "310122393500003";
        const zatca = { phase2: true, crn: "1010010000", street: "King Fahd Road", building: "1234", district: "Al Olaya", city: "Riyadh", postalZone: "12345", additional: "", industry: "Retail" };
        await tx.execute(sql`update businesses set country_id = ${SA}, tax_number_1 = ${VATNO}, tax_label_1 = 'VAT no.', time_zone = 'Asia/Riyadh', currency_code = 'SAR',
          settings = coalesce(settings, '{}'::jsonb) || ${JSON.stringify({ tax: { system: "vat" }, zatca })}::jsonb where id = ${bid}`);
        await seedTaxPreset(tx as never, bid);
        const business = (await tx.select().from(schema.businesses).where(sql`id = ${bid}`))[0]!;
        await tx.execute(sql`update zatca_units set status = 'retired' where business_id = ${bid}`);

        // three shops: Riyadh (own unit, business address), Jeddah (own unit, own address), Dammam (no unit, own address)
        const [riyadh] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const R = Number(riyadh!.id);
        const shop = async (name: string) => Number((await tx.execute<{ id: number }>(sql`insert into locations (business_id, name) values (${bid}, ${name}) returning id`))[0]!.id);
        const J = await shop("T-Jeddah"), D = await shop("T-Dammam");
        await saveShopZatcaAddress(bid, J, { street: "Tahlia St", building: "5678", district: "Al Andalus", city: "Jeddah", postalZone: "23326", additional: "" });
        await saveShopZatcaAddress(bid, D, { street: "King Saud St", building: "4321", district: "Al Faisaliyah", city: "Dammam", postalZone: "32272", additional: "" });
        await expect(saveShopZatcaAddress(bid, D, { street: "x", building: "1", district: "", city: "", postalZone: "", additional: "" })).rejects.toThrow(/building number/);

        const unit = async (locationId: number | null, name: string) => {
          const key = newPrivateKey();
          return Number((await tx.insert(schema.zatcaUnits).values({ businessId: bid, locationId, env: "simulation", commonName: name, serialNumber: `1-Q|2-POS|3-${name}`, orgUnit: name, privateKey: await seal(keyToHex(key)),
            productionToken: "dG9rZW4=", productionSecret: await seal("s3cret"), certificate: testCertificate(key), status: "active", certExpiresAt: new Date(Date.now() + 400 * 86_400_000), lastHash: FIRST_PIH }).returning({ id: schema.zatcaUnits.id }))[0]!.id);
        };
        const uBiz = await unit(null, "POS-ALL"), uR = await unit(R, "POS-R"), uJ = await unit(J, "POS-J");
        // Jeddah's device was set up with its own company and branch details (Settings › ZATCA › device form)
        await tx.execute(sql`update zatca_units set seller = ${JSON.stringify({ name: "Jeddah Branch Co", vatNumber: "300000000000003", crn: "4030000000", industry: "Retail",
          address: { street: "Tahlia St", building: "5678", district: "Al Andalus", city: "Jeddah", postalZone: "23326", additional: "" } })}::jsonb where id = ${uJ}`);

        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const [pcs] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const [vat15] = await tx.execute<{ id: number }>(sql`select id from tax_categories where business_id = ${bid} and name = 'VAT 15%'`);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: R }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [R, J, D] } as unknown as Session;
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, tax_category_id) values (${bid}, 'Charger', 'T-ZB-1', ${pcs!.id}, false, ${vat15!.id}) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-ZB-1', 115) returning id`);
        const [walkIn] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile, gst_type) values (${bid}, 'customer', 'Walk-in', '500000003', 'unregistered') returning id`);
        const sell = (locationId: number) => saveSaleTx(tx as Tx, session, saleSchema.parse({
          id: null, status: "final", subType: "invoice", contactId: Number(walkIn!.id), locationId, docDate: null,
          lines: [{ variationId: Number(v!.id), quantity: 1, unitPrice: 115, priceMode: "inclusive", taxCategoryId: Number(vat15!.id) }], payments: [{ paymentMethodId: Number(cash!.id), accountId: null, amount: 115 }] }));
        const zdoc = async (id: number) => (await tx.execute<{ unit_id: number; icv: number; pih: string; hash: string; xml: string }>(sql`select unit_id::int, icv::int, pih, hash, xml from zatca_documents where document_id = ${id}`))[0]!;

        // 1. each shop with a unit runs its own chain from 1; the second bill of a shop chains to its first
        const r1 = await zdoc((await sell(R)).id), j1 = await zdoc((await sell(J)).id), r2 = await zdoc((await sell(R)).id);
        expect([r1.unit_id, r1.icv, r1.pih]).toEqual([uR, 1, FIRST_PIH]);
        expect([j1.unit_id, j1.icv, j1.pih]).toEqual([uJ, 1, FIRST_PIH]);
        expect([r2.unit_id, r2.icv, r2.pih]).toEqual([uR, 2, r1.hash]);

        // 2. each invoice carries its shop's address: Riyadh has none of its own (the business's), Jeddah its own
        expect(r1.xml).toContain("<cbc:CityName>Riyadh</cbc:CityName>");
        expect(j1.xml).toContain("<cbc:CityName>Jeddah</cbc:CityName>");
        expect(j1.xml).toContain("<cbc:BuildingNumber>5678</cbc:BuildingNumber>");
        expect(j1.xml).toContain("Jeddah Branch Co");
        expect(j1.xml).toContain("300000000000003");
        expect(r1.xml).not.toContain("Jeddah Branch Co"); // Riyadh's device has no details of its own: the business's

        // 3. a shop without its own unit signs on the business-wide unit, with its own address
        const d1 = await zdoc((await sell(D)).id);
        expect([d1.unit_id, d1.icv]).toEqual([uBiz, 1]);
        expect(d1.xml).toContain("<cbc:CityName>Dammam</cbc:CityName>");

        // 4. setting Jeddah up again retires only Jeddah's unit; Riyadh and the business-wide unit keep signing
        await retireUnitsTx(tx as Tx, bid, J);
        const status = async (id: number) => (await tx.execute<{ status: string }>(sql`select status from zatca_units where id = ${id}`))[0]!.status;
        expect([await status(uJ), await status(uR), await status(uBiz)]).toEqual(["retired", "active", "active"]);
        expect((await unitForShop(tx as Tx, bid, J))?.id).toBe(uBiz); // until its new unit is active, Jeddah falls back
        await retireUnitsTx(tx as Tx, bid, null);
        expect(await status(uR)).toBe("active");
        expect(await unitForShop(tx as Tx, bid, D)).toBeNull(); // no unit for Dammam any more: its bills wait for "Sign missing"

        // 5. the screen: units with their shop, shops with their address, the bills with their shop; Dammam's next bill is missing
        await sell(D);
        const view = await zatcaOverview(bid);
        expect(view.units.map((u) => [u.id, u.shop])).toEqual([[uR, (await tx.execute<{ name: string }>(sql`select name from locations where id = ${R}`))[0]!.name]]);
        expect(view.shops.find((l) => l.id === J)?.address.city).toBe("Jeddah");
        expect(view.recent.some((r) => r.shop === "T-Jeddah")).toBe(true);
        expect(view.missing).toBe(0); // Dammam has no active unit at all, so nothing counts as missing there yet

        // 6. a certificate within 30 days of its end is listed (dashboard and Settings › ZATCA warn)
        expect(await zatcaExpiring(bid)).toHaveLength(0);
        await tx.execute(sql`update zatca_units set cert_expires_at = now() + interval '10 days' where id = ${uR}`);
        expect((await zatcaExpiring(bid)).map((u) => u.id)).toEqual([uR]);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 60_000);
});
