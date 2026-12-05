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
import { zatcaResignTestBills, zatcaTestSigned } from "../src/lib/services/zatca";
import { zatcaAlerts } from "../src/lib/services/zatca-monitor";
import { seal } from "../src/lib/db/secret-box";
import { countryByCode } from "../src/lib/countries";
import { newPrivateKey, keyToHex } from "../src/lib/zatca/csr";
import { FIRST_PIH } from "../src/lib/zatca/ubl";
import { testCertificate } from "./zatca-fixtures";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/**
 * Bills signed on a test device (simulation) are signed again on the Production device once there is one ("Sign again
 * on Production", zatcaResignTestBills): new counter in the live chain, test signature kept in zatca_versions, queued
 * for ZATCA. A shop that still signs on a test device is left alone. One rolled-back transaction.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("ZATCA: bills signed on a test device, signed again on Production", () => {
  it("counts them, signs them again oldest first on Production, keeps the test version", async () => {
    process.env.DB_CRED_KEY ||= btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const bid = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!.id;
        await tx.execute(sql`select id from number_sequences where business_id = ${bid} order by id for update`);
        const SA = countryByCode("SA")!.id;
        const zatca = { phase2: true, crn: "1010010000", street: "King Fahd Road", building: "1234", district: "Al Olaya", city: "Riyadh", postalZone: "12345", additional: "", industry: "Retail" };
        await tx.execute(sql`update businesses set country_id = ${SA}, tax_number_1 = '310122393500003', tax_label_1 = 'VAT no.', time_zone = 'Asia/Riyadh', currency_code = 'SAR',
          settings = coalesce(settings, '{}'::jsonb) || ${JSON.stringify({ tax: { system: "vat" }, zatca })}::jsonb where id = ${bid}`);
        await seedTaxPreset(tx as never, bid);
        const business = (await tx.select().from(schema.businesses).where(sql`id = ${bid}`))[0]!;
        await tx.execute(sql`update zatca_units set status = 'retired' where business_id = ${bid}`);
        const unit = async (env: string, locationId: number | null) => {
          const key = newPrivateKey();
          return (await tx.insert(schema.zatcaUnits).values({ businessId: bid, locationId, env, commonName: `POS-${env}`, serialNumber: "1-Q|2-POS|3-A", orgUnit: "Main", privateKey: await seal(keyToHex(key)),
            productionToken: "dG9rZW4=", productionSecret: await seal("s3cret"), certificate: testCertificate(key), status: "active", lastHash: FIRST_PIH }).returning({ id: schema.zatcaUnits.id }))[0]!.id;
        };

        const locs = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(locs[0]!.id);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const [pcs] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const [vat15] = await tx.execute<{ id: number }>(sql`select id from tax_categories where business_id = ${bid} and name = 'VAT 15%'`);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, tax_category_id) values (${bid}, 'Charger', 'T-ZT-1', ${pcs!.id}, false, ${vat15!.id}) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-ZT-1', 115) returning id`);
        const sell = async () => (await tx.transaction(async (sp) => saveSaleTx(sp as Tx, session, saleSchema.parse({
          id: null, status: "final", subType: "invoice", contactId: null, locationId: L, docDate: null,
          lines: [{ variationId: Number(v!.id), quantity: 1, unitPrice: 115, priceMode: "inclusive", taxCategoryId: Number(vat15!.id) }], payments: [{ paymentMethodId: Number(cash!.id), accountId: null, amount: 115 }] })))).id;
        const zdoc = async (id: number) => (await tx.execute<{ env: string; icv: number; uuid: string; unit_id: number }>(sql`
          select u.env, z.icv::int, z.uuid::text, z.unit_id::int from zatca_documents z join zatca_units u on u.id = z.unit_id where z.document_id = ${id}`))[0];

        // 1. testing on Simulation: two bills signed there
        const sim = await unit("simulation", null);
        const a = await sell(); const b = await sell();
        expect([(await zdoc(a))!.env, (await zdoc(b))!.env]).toEqual(["simulation", "simulation"]);
        const simA = (await zdoc(a))!;
        // nothing to do yet: no Production device
        expect(await zatcaTestSigned(bid)).toEqual({ total: 2, ready: 0 });
        expect(await zatcaResignTestBills(bid, userRow.id)).toEqual({ signed: 0, of: 0, failed: [] });

        // 2. going live: Simulation retired, a Production device for the whole business
        await tx.execute(sql`update zatca_units set status = 'retired' where id = ${sim}`);
        const prod = await unit("production", null);
        expect(await zatcaTestSigned(bid)).toEqual({ total: 2, ready: 2 });
        const alerts = await zatcaAlerts(bid, business.settings, []);
        expect(alerts.some((x) => /2 bills were signed on a test device/.test(x.text))).toBe(true);

        // 3. "Sign again on Production": oldest first, counters 1 and 2 of the live chain, queued, test version kept
        expect(await zatcaResignTestBills(bid, userRow.id)).toEqual({ signed: 2, of: 2, failed: [] });
        const [na, nb] = [(await zdoc(a))!, (await zdoc(b))!];
        expect([na.env, na.icv, na.unit_id, nb.icv]).toEqual(["production", 1, prod, 2]);
        expect(na.uuid).not.toBe(simA.uuid);
        const kept = await tx.execute<{ uuid: string; unit_id: number }>(sql`select uuid::text, unit_id::int from zatca_versions where document_id = ${a}`);
        expect(kept.map((k) => [k.uuid, k.unit_id])).toEqual([[simA.uuid, sim]]);
        const jobs = await tx.execute<{ n: number }>(sql`select count(*)::int as n from jobs where idempotency_key in (${`zatca:${a}`}, ${`zatca:${b}`}) and status = 'queued'`);
        expect(jobs[0]!.n).toBe(2);
        expect(await zatcaTestSigned(bid)).toEqual({ total: 0, ready: 0 });

        // 4. a shop that still signs on its own Simulation device is left alone, even with a Production device for the rest
        await unit("simulation", L);
        const c = await sell();
        expect((await zdoc(c))!.env).toBe("simulation");
        expect(await zatcaTestSigned(bid)).toEqual({ total: 1, ready: 0 });
        expect((await zatcaResignTestBills(bid, userRow.id)).of).toBe(0);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 60_000);
});
