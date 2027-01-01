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
import { seal } from "../src/lib/db/secret-box";
import { countryByCode } from "../src/lib/countries";
import { newPrivateKey, keyToHex } from "../src/lib/zatca/csr";
import { FIRST_PIH } from "../src/lib/zatca/ubl";
import { LATEST_SEND_HOURS, sendScheduleOf } from "../src/lib/einv/send-schedule";
import { testCertificate } from "./zatca-fixtures";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

// docs/36 §7: B2C bills held for the business's send times; B2B straight away; not an "overdue" alert while held
run("ZATCA send times", () => {
  it("holds a B2C bill's job until the set time, within the limit, and the watch does not call it late", async () => {
    process.env.DB_CRED_KEY ||= btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const w = await import("../src/lib/services/zatca-watch");
    const { zatcaAlerts, zatcaDevices } = await import("../src/lib/services/zatca-monitor");
    const { saveSendSchedule } = await import("../src/lib/services/send-schedule");
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const bid = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!.id;
        await tx.execute(sql`select id from number_sequences where business_id = ${bid} order by id for update`);
        const SA = countryByCode("SA")!.id;
        const zatca = { phase2: true, crn: "1010010000", street: "King Fahd Road", building: "1234", district: "Al Olaya", city: "Riyadh", postalZone: "12345", additional: "", industry: "Retail" };
        await tx.execute(sql`update businesses set country_id = ${SA}, tax_number_1 = '310122393500003', tax_label_1 = 'VAT no.', time_zone = 'Asia/Riyadh', currency_code = 'SAR', is_active = true,
          settings = coalesce(settings, '{}'::jsonb) || ${JSON.stringify({ tax: { system: "vat" }, zatca })}::jsonb where id = ${bid}`);
        await seedTaxPreset(tx as never, bid);
        const business = (await tx.select().from(schema.businesses).where(sql`id = ${bid}`))[0]!;
        await tx.execute(sql`update zatca_units set status = 'retired' where business_id = ${bid}`);
        // other businesses in the test database are left out of the watch
        await tx.execute(sql`update zatca_units set env = 'simulation' where business_id <> ${bid}`);
        const key = newPrivateKey();
        await tx.insert(schema.zatcaUnits).values({ businessId: bid, env: "production", commonName: "POS-S", serialNumber: "1-Q|2-POS|3-S", orgUnit: "Main", privateKey: await seal(keyToHex(key)),
          productionToken: "dG9rZW4=", productionSecret: await seal("s3cret"), certificate: testCertificate(key), certExpiresAt: new Date(Date.now() + 5 * 86_400_000), status: "active", lastHash: FIRST_PIH });
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const [pcs] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const [vat15] = await tx.execute<{ id: number }>(sql`select id from tax_categories where business_id = ${bid} and name = 'VAT 15%'`);
        const V15 = Number(vat15!.id);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, tax_category_id) values (${bid}, 'Item S', 'T-ZS-1', ${pcs!.id}, false, ${V15}) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-ZS-1', 115) returning id`);
        const sell = async (contactId: number | null = null) => (await tx.transaction(async (x) => saveSaleTx(x as Tx, session, saleSchema.parse({
          id: null, status: "final", subType: "invoice", contactId, locationId: L, docDate: null,
          lines: [{ variationId: Number(v!.id), quantity: 1, unitPrice: 115, priceMode: "inclusive", taxCategoryId: V15 }],
          payments: [{ paymentMethodId: Number(cash!.id), amount: 115 }] })))).id;
        const job = async (doc: number) => (await tx.execute<{ run_after: Date; attempts: number }>(sql`select run_after, attempts from jobs where idempotency_key = ${`zatca:${doc}`}`))[0]!;

        // straight away (the default): the job can run now
        const now0 = await sell();
        expect(new Date((await job(now0)).run_after).getTime()).toBeLessThanOrEqual(Date.now() + 1000);

        // set times: a time two hours ahead on the Riyadh clock
        const hhmm = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Riyadh", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(Date.now() + 2 * 3_600_000));
        await saveSendSchedule(bid, userRow.id, "zatca", { mode: "scheduled", times: [hhmm] });
        const saved = (await tx.select().from(schema.businesses).where(sql`id = ${bid}`))[0]!;
        expect((saved.settings as { zatca: { sendSchedule: unknown; phase2: boolean } }).zatca).toMatchObject({ phase2: true, sendSchedule: { mode: "scheduled", times: [hhmm] } });
        session.business = { ...session.business!, settings: saved.settings };
        const held = await sell();
        const at = new Date((await job(held)).run_after).getTime();
        expect(at).toBeGreaterThan(Date.now() + 100 * 60_000);
        expect(at).toBeLessThanOrEqual(Date.now() + LATEST_SEND_HOURS * 3_600_000);

        // held 13 hours (past the 12-hour alert) but still waiting for its time: not overdue, shown as scheduled
        await tx.execute(sql`update zatca_documents set created_at = now() - interval '13 hours' where document_id = ${held}`);
        await tx.execute(sql`update zatca_documents set status = 'reported' where document_id = ${now0}`);
        await tx.execute(sql`insert into jobs (kind, class, status) values ('zatca_watch', 'light', 'done')`);
        const q = await w.zatcaQueueHealth(bid);
        expect(q.scheduled).toBe(1);
        expect(q.nextAt?.getTime()).toBe(at);
        expect((await w.zatcaWatchItems(bid, "Asia/Riyadh")).some((i) => i.key.startsWith("overdue:"))).toBe(false);
        const devices = await zatcaDevices(bid, { from: "", to: "" }, "Asia/Riyadh");
        expect((await zatcaAlerts(bid, saved.settings, devices, q)).some((a) => a.text.includes("waiting more than"))).toBe(false);

        // its time came and went without a send (PC was off, line down after a try): overdue again
        await tx.execute(sql`update jobs set run_after = now() - interval '1 minute' where idempotency_key = ${`zatca:${held}`}`);
        expect((await w.zatcaWatchItems(bid, "Asia/Riyadh")).some((i) => i.key.startsWith("overdue:"))).toBe(true);

        // B2B: straight away while only B2C bills wait …
        const [acme] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, entity_type, display_name, mobile, gst_type, tax_number) values (${bid}, 'customer', 'business', 'Acme Trading', '500000078', 'unregistered', '300000000000003') returning id`);
        await tx.execute(sql`insert into contact_addresses (contact_id, label, line_1, building_no, district, city, zip_code, is_default_billing) values (${acme!.id}, 'Billing', 'Tahlia St', '5678', 'Al Andalus', 'Jeddah', '23326', true)`);
        const b2bNow = await sell(Number(acme!.id));
        expect((await tx.execute<{ kind: string }>(sql`select kind from zatca_documents where document_id = ${b2bNow}`))[0]!.kind).toBe("standard");
        expect(new Date((await job(b2bNow)).run_after).getTime()).toBeLessThanOrEqual(Date.now() + 1000);
        // … and at the set times once the business chooses so, without the "not cleared" alert while it waits
        expect(sendScheduleOf(saved.settings, "zatca").b2b).toBe("instant");
        await saveSendSchedule(bid, userRow.id, "zatca", { mode: "instant", times: [hhmm], b2b: "scheduled" });
        const saved2 = (await tx.select().from(schema.businesses).where(sql`id = ${bid}`))[0]!;
        expect(sendScheduleOf(saved2.settings, "zatca")).toEqual({ mode: "instant", times: [hhmm], b2b: "scheduled" });
        session.business = { ...session.business!, settings: saved2.settings };
        await tx.execute(sql`update zatca_documents set status = 'cleared' where document_id = ${b2bNow}`);
        const b2bHeld = await sell(Number(acme!.id));
        expect(new Date((await job(b2bHeld)).run_after).getTime()).toBeGreaterThan(Date.now() + 100 * 60_000);
        const b2cNow = await sell();
        expect(new Date((await job(b2cNow)).run_after).getTime()).toBeLessThanOrEqual(Date.now() + 1000);
        await tx.execute(sql`update zatca_documents set created_at = now() - interval '2 hours' where document_id = ${b2bHeld}`);
        expect((await w.zatcaWatchItems(bid, "Asia/Riyadh")).some((i) => i.key.startsWith("b2b:"))).toBe(false);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 90_000);
});
