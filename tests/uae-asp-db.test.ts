import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { saveSaleTx, saleSchema, cancelSaleTx } from "../src/lib/services/sale-post";
import { seedTaxPreset } from "../src/lib/services/seed-defaults";
import { seal } from "../src/lib/db/secret-box";
import { countryByCode } from "../src/lib/countries";
import { ASP_JOB, aspMetaOf, aspOn, aspOverview, aspRefresh, aspSendJob, aspTest } from "../src/lib/services/asp";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/**
 * UAE ASP connector over saved bills (docs/modules/tax-and-invoice-templates.md §UAE ASP connector): a B2B bill is
 * queued for the business's ASP as it is saved, the job sends its PINT AE XML (a fake ASP stands in), the status call
 * moves it to delivered, and a bill the ASP has can't be cancelled. A walk-in bill is never sent. One rolled-back transaction.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("UAE ASP over saved bills", () => {
  it("queues, sends, checks and locks", async () => {
    process.env.DB_CRED_KEY ||= btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const bid = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!.id;
        await tx.execute(sql`select id from number_sequences where business_id = ${bid} order by id for update`);
        const asp = { enabled: true, auto: true, provider: "TronStride FZC", baseUrl: "https://asp.test/v1", sendPath: "/documents", statusPath: "/documents/{id}",
          authType: "api_key", apiKeyHeader: "X-API-Key", body: "json_base64", jsonField: "document", idPath: "data.id", statusField: "data.status", errorsPath: "errors", secretSealed: await seal("live-key") };
        await tx.execute(sql`update businesses set country_id = ${countryByCode("AE")!.id}, tax_number_1 = '100123456700003', time_zone = 'Asia/Dubai', currency_code = 'AED',
          settings = coalesce(settings, '{}'::jsonb) || ${JSON.stringify({ tax: { system: "vat" }, uae: { asp } })}::jsonb where id = ${bid}`);
        await seedTaxPreset(tx as never, bid);
        const business = (await tx.select().from(schema.businesses).where(sql`id = ${bid}`))[0]!;
        expect(aspOn(business)).toBe(true);
        expect(aspOn({ ...business, countryId: countryByCode("IN")!.id })).toBe(false); // UAE only

        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);
        await tx.execute(sql`update locations set state = 'Dubai', city = 'Dubai' where id = ${L}`);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const [pcs] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const [vat5] = await tx.execute<{ id: number }>(sql`select id from tax_categories where business_id = ${bid} and name = 'VAT 5%'`);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        await tx.execute(sql`update documents set status = 'cancelled' where business_id = ${bid} and type in ('sale', 'sale_return') and status <> 'cancelled'`);
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, tax_category_id) values (${bid}, 'Tablet', 'T-ASP-1', ${pcs!.id}, false, ${vat5!.id}) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-ASP-1', 1050) returning id`);
        const contact = async (name: string, trn: string | null) => Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile, tax_number, gst_type) values (${bid}, 'customer', ${name}, '501234567', ${trn}, 'registered') returning id`))[0]!.id);
        const sell = (contactId: number) => saveSaleTx(tx as Tx, session, saleSchema.parse({ id: null, status: "final", subType: "invoice", contactId, locationId: L, docDate: null,
          lines: [{ variationId: Number(v!.id), quantity: 1, unitPrice: 1050, priceMode: "inclusive", taxCategoryId: Number(vat5!.id) }], payments: [{ paymentMethodId: Number(cash!.id), accountId: null, amount: 1050 }] }));
        const b2b = await sell(await contact("Sharjah Traders", "100765432100003"));
        const walkIn = await sell(await contact("Cash buyer", null));

        const meta = async (id: number) => aspMetaOf((await tx.select({ meta: schema.documents.meta }).from(schema.documents).where(sql`id = ${id}`))[0]!.meta);
        const jobs = await tx.execute<{ id: number; payload: { documentId: number } }>(sql`select id, payload from jobs where kind = ${ASP_JOB} and business_id = ${bid} order by id`);
        expect(jobs.map((j) => j.payload.documentId)).toEqual([b2b.id]); // the walk-in bill is not an e-invoice
        expect((await meta(b2b.id))?.status).toBe("queued");
        expect(await meta(walkIn.id)).toBeNull();

        // the job: the fake ASP takes it and says it is processing
        const calls: Array<{ url: string; init: RequestInit }> = [];
        const fakeAsp = (status: number, body: unknown) => (async (u: string | URL | Request, init?: RequestInit) => { calls.push({ url: String(u), init: init! }); return new Response(JSON.stringify(body), { status }); }) as typeof fetch;
        const job = { id: jobs[0]!.id, payload: { documentId: b2b.id }, attempts: 1, maxAttempts: 10 } as never;
        await expect(aspSendJob(job, fakeAsp(503, {}))).rejects.toThrow(/ASP 503/); // retried later
        expect((await meta(b2b.id))?.status).toBe("error");
        expect(await aspSendJob(job, fakeAsp(202, { data: { id: "D-42", status: "Processing" } }))).toMatchObject({ result: { state: "sent" } });
        const sent = calls[calls.length - 1]!;
        expect(sent.url).toBe("https://asp.test/v1/documents");
        expect((sent.init.headers as Record<string, string>)["X-API-Key"]).toBe("live-key");
        const xml = new TextDecoder().decode(Uint8Array.from(atob(JSON.parse(String(sent.init.body)).document), (c) => c.charCodeAt(0)));
        expect(xml).toMatch(/<cbc:ID>/); expect(xml).toMatch(/100765432100003|1007654321/);
        expect(await meta(b2b.id)).toMatchObject({ status: "sent", aspId: "D-42", aspStatus: "Processing" });
        expect(await aspSendJob(job, fakeAsp(500, {}))).toMatchObject({ result: { skipped: "sent" } }); // never sent twice

        // a bill the ASP has is fixed
        await expect(cancelSaleTx(tx as Tx, session, b2b.id, null, "refund")).rejects.toThrow(/ASP/);

        // status: delivered
        expect(await aspRefresh(bid, b2b.id, fakeAsp(200, { data: { id: "D-42", status: "Delivered" } }))).toMatchObject({ status: "delivered", aspId: "D-42" });
        expect(calls[calls.length - 1]!.url).toBe("https://asp.test/v1/documents/D-42");
        expect(await aspOverview(bid)).toMatchObject({ delivered: 1 });
        expect(await aspTest(business.settings, fakeAsp(404, {}))).toMatchObject({ ok: true });
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  }, 60000);
});
