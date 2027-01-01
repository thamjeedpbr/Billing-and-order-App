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
import { ASP_JOB, aspMetaOf, aspOn, aspOverview, aspRefresh, aspSendJob, aspTest, releaseWaitingBills } from "../src/lib/services/asp";
import { chargesNow } from "../src/lib/services/uae-einv-charges";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx, getControlDb: async () => h.tx }));
vi.mock("@/lib/db/log", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/log")>()), logPlatform: async () => {} }));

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
          settings = coalesce(settings, '{}'::jsonb) || ${JSON.stringify({ tax: { system: "vat" }, uae: { asp, legalIdType: "TL", legalId: "CN-1234567", legalIdAuthority: "Dubai Economy and Tourism" } })}::jsonb where id = ${bid}`);
        await seedTaxPreset(tx as never, bid);
        const business = (await tx.select().from(schema.businesses).where(sql`id = ${bid}`))[0]!;
        expect(await aspOn(business)).toBe(true);
        expect(await aspOn({ ...business, countryId: countryByCode("IN")!.id })).toBe(false); // UAE only

        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);
        await tx.execute(sql`update locations set state = 'Dubai', city = 'Dubai', address_line_1 = 'Al Fahidi St 4' where id = ${L}`);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const [pcs] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const [vat5] = await tx.execute<{ id: number }>(sql`select id from tax_categories where business_id = ${bid} and name = 'VAT 5%'`);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        await tx.execute(sql`update documents set status = 'cancelled' where business_id = ${bid} and type in ('sale', 'sale_return') and status <> 'cancelled'`);
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, tax_category_id) values (${bid}, 'Tablet', 'T-ASP-1', ${pcs!.id}, false, ${vat5!.id}) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-ASP-1', 1050) returning id`);
        const address = (id: number) => tx.execute(sql`insert into contact_addresses (contact_id, label, line_1, city, state, is_default_billing) values (${id}, 'Billing', 'King Faisal St', 'Sharjah', 'Sharjah', true)`);
        const contact = async (name: string, trn: string | null, withAddress = true) => { const id = Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile, tax_number, gst_type) values (${bid}, 'customer', ${name}, '501234567', ${trn}, 'registered') returning id`))[0]!.id); if (withAddress) await address(id); return id; };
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

        // a bill cancelled while it waits for its send time: never sent, and it reads "not sent" — not "rejected"
        const early = await sell(await contact("Fujairah Foods", "100765432100003"));
        expect((await meta(early.id))?.status).toBe("queued");
        await cancelSaleTx(tx as Tx, session, early.id, "Wrong customer", "refund");
        const [jobE] = await tx.execute<{ id: number }>(sql`select id from jobs where kind = ${ASP_JOB} and business_id = ${bid} and payload->>'documentId' = ${String(early.id)}`);
        const sentBefore = calls.length;
        expect(await aspSendJob({ id: jobE!.id, payload: { documentId: early.id }, attempts: 1, maxAttempts: 10 } as never, fakeAsp(202, {}))).toMatchObject({ result: { skipped: "cancelled" } });
        expect(calls.length).toBe(sentBefore);
        expect(await meta(early.id)).toBeNull();

        // status: delivered
        expect(await aspRefresh(bid, b2b.id, fakeAsp(200, { data: { id: "D-42", status: "Delivered" } }))).toMatchObject({ status: "delivered", aspId: "D-42" });
        expect(calls[calls.length - 1]!.url).toBe("https://asp.test/v1/documents/D-42");
        expect(await aspOverview(bid)).toMatchObject({ delivered: 1 });
        expect(await aspTest(business.settings, fakeAsp(404, {}))).toMatchObject({ ok: true });

        // docs/37 §12: Super admin puts the company on Quikpair's provider (the practice account) — it wins over Settings
        const [practice] = await tx.insert(schema.einvProviders).values({ code: "practice-t", name: "Practice provider", support: "test", adapter: "sandbox" }).returning();
        const [ours] = await tx.insert(schema.einvAccounts).values({ publicId: "t-ours", owner: "platform", providerId: practice!.id, env: "test", label: "Practice" }).returning();
        await tx.insert(schema.einvAssignments).values({ businessId: bid, mode: "quikpair", accountId: ours!.id, autoSend: true });
        const b2b2 = await sell(await contact("Ajman Supplies", "100765432100003"));
        const [job2] = await tx.execute<{ id: number }>(sql`select id from jobs where kind = ${ASP_JOB} and business_id = ${bid} and payload->>'documentId' = ${String(b2b2.id)}`);
        expect(job2).toBeTruthy();
        const before = calls.length;
        expect(await aspSendJob({ id: job2!.id, payload: { documentId: b2b2.id }, attempts: 1, maxAttempts: 10 } as never, fakeAsp(500, {}))).toMatchObject({ result: { state: "delivered" } });
        expect(calls.length).toBe(before); // the practice provider sends nothing anywhere
        expect(await meta(b2b2.id)).toMatchObject({ status: "delivered", aspId: expect.stringMatching(/^PRACTICE-/), accountId: ours!.id, provider: "Practice provider" });

        // docs/37 §12.6 charges: the bill the provider took is counted; 1 included a month, "stop until bills are added"
        expect(await chargesNow(bid, "Asia/Dubai")).toMatchObject({ sent: 1, allowed: 0, extraCharge: "0.00", canSend: true }); // nothing set yet: nothing included, no price
        await tx.update(schema.einvAssignments).set({ billing: "included", billsIncluded: 1, pricePerBill: "0.50", overLimit: "hold" }).where(sql`business_id = ${bid}`);
        expect(await chargesNow(bid, "Asia/Dubai")).toMatchObject({ sent: 1, allowed: 1, state: "full", canSend: false });
        const held = await sell(await contact("Umm Al Quwain Mart", "100765432100003"));
        const [jobH] = await tx.execute<{ id: number }>(sql`select id from jobs where kind = ${ASP_JOB} and business_id = ${bid} and payload->>'documentId' = ${String(held.id)}`);
        expect(await aspSendJob({ id: jobH!.id, payload: { documentId: held.id }, attempts: 1, maxAttempts: 10 } as never, fakeAsp(500, {}))).toMatchObject({ result: { skipped: "waiting for bills" } });
        expect(await meta(held.id)).toMatchObject({ status: "waiting" });
        await tx.execute(sql`update jobs set status = 'done' where id = ${jobH!.id}`);
        // Super admin adds a pack of 10: the waiting bill is queued again and goes
        await tx.insert(schema.einvPayments).values({ businessId: bid, period: (await chargesNow(bid, "Asia/Dubai"))!.period, bills: 10, amount: "5.00", method: "bank" });
        expect(await releaseWaitingBills(bid)).toBe(1);
        expect(await meta(held.id)).toMatchObject({ status: "queued" });
        const [jobR] = await tx.execute<{ id: number }>(sql`select id from jobs where kind = ${ASP_JOB} and business_id = ${bid} and payload->>'documentId' = ${String(held.id)} and status = 'queued'`);
        expect(await aspSendJob({ id: jobR!.id, payload: { documentId: held.id }, attempts: 1, maxAttempts: 10 } as never, fakeAsp(500, {}))).toMatchObject({ result: { state: "delivered" } });
        expect(await chargesNow(bid, "Asia/Dubai")).toMatchObject({ sent: 2, included: 1, added: 10, allowed: 11, extra: 0, canSend: true });
        // "keep sending": no limit stops it, past the limit each bill is an extra at 0.50
        await tx.update(schema.einvAssignments).set({ billing: "per_bill", overLimit: "charge" }).where(sql`business_id = ${bid}`);
        await tx.delete(schema.einvPayments).where(sql`business_id = ${bid}`);
        expect(await chargesNow(bid, "Asia/Dubai")).toMatchObject({ sent: 2, allowed: 0, extra: 2, extraCharge: "1.00", due: "1.00", canSend: true });

        // docs/37 §1.4: a business without a TRN is sent (predefined address); a consumer and the same tax group are not
        await tx.update(schema.einvAssignments).set({ billing: "none" }).where(sql`business_id = ${bid}`);
        const noTrn = Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, entity_type, display_name, business_name, mobile, gst_type) values (${bid}, 'customer', 'business', 'Corner Grocery', 'Corner Grocery', '501234568', 'unregistered') returning id`))[0]!.id);
        // nothing to name them by: it is not sent, the bill says what to fix, and it goes once that is done
        const unnamed = await sell(noTrn);
        const [jobU] = await tx.execute<{ id: number }>(sql`select id from jobs where kind = ${ASP_JOB} and business_id = ${bid} and payload->>'documentId' = ${String(unnamed.id)}`);
        const jobRow = { id: jobU!.id, payload: { documentId: unnamed.id }, attempts: 1, maxAttempts: 10 } as never, usedBefore = (await chargesNow(bid, "Asia/Dubai"))!.sent;
        expect(await aspSendJob(jobRow, fakeAsp(500, {}))).toMatchObject({ result: { skipped: "needs fixing" } });
        expect(await meta(unnamed.id)).toMatchObject({ status: "fix", errors: ["The customer's address, city, emirate", "The customer's trade licence or other ID number"] });
        expect((await chargesNow(bid, "Asia/Dubai"))!.sent).toBe(usedBefore); // not counted
        await address(noTrn);
        await tx.execute(sql`update contacts set buyer_id_scheme = 'TL', buyer_id = 'SH-99', buyer_id_authority = 'Sharjah Economic Development' where id = ${noTrn}`);
        expect(await aspSendJob(jobRow, fakeAsp(500, {}))).toMatchObject({ result: { state: "delivered" } });
        const small = await sell(noTrn);
        const [jobS] = await tx.execute<{ id: number }>(sql`select id from jobs where kind = ${ASP_JOB} and business_id = ${bid} and payload->>'documentId' = ${String(small.id)}`);
        expect(jobS).toBeTruthy();
        const nPractice = calls.length;
        expect(await aspSendJob({ id: jobS!.id, payload: { documentId: small.id }, attempts: 1, maxAttempts: 10 } as never, fakeAsp(500, {}))).toMatchObject({ result: { state: "delivered" } });
        expect(calls.length).toBe(nPractice);
        const person = await sell(await contact("A shopper", null));
        const grouped = Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, entity_type, display_name, business_name, mobile, tax_number, gst_type, einv_excluded) values (${bid}, 'customer', 'business', 'Sister Co', 'Sister Co', '501234569', '100765432100003', 'regular', true) returning id`))[0]!.id);
        const intra = await sell(grouped);
        const queued = await tx.execute<{ d: string }>(sql`select payload->>'documentId' as d from jobs where kind = ${ASP_JOB} and business_id = ${bid}`);
        expect(queued.map((q) => Number(q.d))).not.toContain(person.id);
        expect(queued.map((q) => Number(q.d))).not.toContain(intra.id);

        // an own provider with no keys yet: nothing is queued, and the bill page says why
        const [generic] = await tx.insert(schema.einvProviders).values({ code: "gen-t", name: "Flick Network", support: "setup", adapter: "generic",
          genericConfig: { baseUrl: "https://flick.test/v3", sendPath: "/documents", statusPath: "/documents/{id}", authType: "api_key", apiKeyHeader: "x-flick-auth-key", idPath: "id", statusField: "exchange_status" } }).returning();
        const [own] = await tx.insert(schema.einvAccounts).values({ publicId: "t-own", owner: "business", businessId: bid, providerId: generic!.id, env: "live", label: "Own" }).returning();
        await tx.update(schema.einvAssignments).set({ mode: "own", accountId: own!.id, previousAccountId: ours!.id }).where(sql`business_id = ${bid}`);
        expect(await aspOn(business)).toBe(false);
        // keys entered: it sends to the live address with the provider's own header
        await tx.update(schema.einvAccounts).set({ credentialsSealed: await seal(JSON.stringify({ secret: "flick-key" })) }).where(sql`id = ${own!.id}`);
        expect(await aspOn(business)).toBe(true);
        const b2b3 = await sell(await contact("Fujairah Foods", "100765432100003"));
        const [job3] = await tx.execute<{ id: number }>(sql`select id from jobs where kind = ${ASP_JOB} and business_id = ${bid} and payload->>'documentId' = ${String(b2b3.id)}`);
        expect(await aspSendJob({ id: job3!.id, payload: { documentId: b2b3.id }, attempts: 1, maxAttempts: 10 } as never, fakeAsp(201, { id: "F-1", exchange_status: "sent" }))).toMatchObject({ result: { state: "sent" } });
        expect(calls[calls.length - 1]!.url).toBe("https://flick.test/v3/documents");
        expect((calls[calls.length - 1]!.init.headers as Record<string, string>)["x-flick-auth-key"]).toBe("flick-key");
        expect((await tx.select().from(schema.einvAccounts).where(sql`id = ${own!.id}`))[0]).toMatchObject({ status: "connected" });
        // the bill sent through the practice account still asks the practice account, not Flick
        const n = calls.length;
        expect(await aspRefresh(bid, b2b2.id, fakeAsp(500, {}))).toMatchObject({ status: "delivered", accountId: ours!.id });
        expect(calls.length).toBe(n);
        // a refused sign-in is kept on the account for Super admin
        const b2b4 = await sell(await contact("RAK Retail", "100765432100003"));
        const [job4] = await tx.execute<{ id: number }>(sql`select id from jobs where kind = ${ASP_JOB} and business_id = ${bid} and payload->>'documentId' = ${String(b2b4.id)}`);
        await aspSendJob({ id: job4!.id, payload: { documentId: b2b4.id }, attempts: 1, maxAttempts: 10 } as never, fakeAsp(401, { message: "bad key" }));
        expect((await tx.select().from(schema.einvAccounts).where(sql`id = ${own!.id}`))[0]).toMatchObject({ status: "failing" });
        // "Not yet": nothing goes
        await tx.update(schema.einvAssignments).set({ mode: "off" }).where(sql`business_id = ${bid}`);
        expect(await aspOn(business)).toBe(false);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  }, 60000);
});
