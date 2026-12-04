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
import {
  BILL_TABS, billRowView, cleanBillFilter, codeOf, hintFor, listZatcaBills, zatcaAlerts, zatcaBillCounts, zatcaBillDetail, zatcaChainCheck, zatcaDevices, zatcaProblems, zatcaStats,
} from "../src/lib/services/zatca-monitor";
import { testCertificate } from "./zatca-fixtures";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/** Settings › ZATCA › Monitor and Bills (docs/mockups/zatca-monitor.html): figures, device health, messages, the bill list, details, chain check. */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

describe("ZATCA messages", () => {
  it("finds the code and a plain-words hint", () => {
    expect(codeOf("BR-KSA-63: buyer address incomplete")).toBe("BR-KSA-63");
    expect(codeOf("ZATCA 401: Unauthorized")).toBe("HTTP 401");
    expect(codeOf("fetch failed")).toBe("Unreachable");
    expect(hintFor("BR-KSA-63", "")).toMatch(/customer's address/);
    expect(hintFor("HTTP 503", "")).toMatch(/sent again automatically/);
    expect(hintFor("XYZ", "nothing known")).toBeNull();
  });
  it("cleans the URL filters", () => {
    expect(cleanBillFilter({ status: "rejected", unit: "4", kind: "standard", from: "2026-12-01", to: "bad" })).toMatchObject({ status: "rejected", unit: 4, kind: "standard", from: "2026-12-01", to: "" });
    expect(cleanBillFilter({ status: "drop table" }).status).toBe("all");
  });
});

run("ZATCA monitor", () => {
  it("shows each device's health, the period's figures and every bill with what ZATCA said", async () => {
    process.env.DB_CRED_KEY ||= btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const bid = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!.id;
        await tx.execute(sql`select id from number_sequences where business_id = ${bid} order by id for update`);
        const SA = countryByCode("SA")!.id, TZ = "Asia/Riyadh";
        const zatca = { phase2: true, crn: "1010010000", street: "King Fahd Road", building: "1234", district: "Al Olaya", city: "Riyadh", postalZone: "12345", additional: "", industry: "Retail" };
        await tx.execute(sql`update businesses set country_id = ${SA}, tax_number_1 = '310122393500003', tax_label_1 = 'VAT no.', time_zone = ${TZ}, currency_code = 'SAR',
          settings = coalesce(settings, '{}'::jsonb) || ${JSON.stringify({ tax: { system: "vat" }, zatca })}::jsonb where id = ${bid}`);
        await seedTaxPreset(tx as never, bid);
        const business = (await tx.select().from(schema.businesses).where(sql`id = ${bid}`))[0]!;
        await tx.execute(sql`update zatca_units set status = 'retired' where business_id = ${bid}`);
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);

        const key = newPrivateKey();
        const U = (await tx.insert(schema.zatcaUnits).values({ businessId: bid, locationId: null, env: "production", commonName: "POS-1", serialNumber: "1-Q|2-POS|3-1", orgUnit: "Main", privateKey: await seal(keyToHex(key)),
          productionToken: "dG9rZW4=", productionSecret: await seal("s3cret"), certificate: testCertificate(key), status: "active", certExpiresAt: new Date(Date.now() + 400 * 86_400_000), lastHash: FIRST_PIH }).returning({ id: schema.zatcaUnits.id }))[0]!.id;

        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const [pcs] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const [vat15] = await tx.execute<{ id: number }>(sql`select id from tax_categories where business_id = ${bid} and name = 'VAT 15%'`);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, tax_category_id) values (${bid}, 'Charger', 'T-ZM-1', ${pcs!.id}, false, ${vat15!.id}) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-ZM-1', 115) returning id`);
        const [walkIn] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile, gst_type) values (${bid}, 'customer', 'Walk-in', '500000004', 'unregistered') returning id`);
        const sell = async () => (await saveSaleTx(tx as Tx, session, saleSchema.parse({
          id: null, status: "final", subType: "invoice", contactId: Number(walkIn!.id), locationId: L, docDate: null,
          lines: [{ variationId: Number(v!.id), quantity: 1, unitPrice: 115, priceMode: "inclusive", taxCategoryId: Number(vat15!.id) }], payments: [{ paymentMethodId: Number(cash!.id), accountId: null, amount: 115 }] }))).id;

        const a = await sell(), b = await sell(), c = await sell(), d = await sell();
        const set = (id: number, q: ReturnType<typeof sql>) => tx.execute(sql`update zatca_documents set ${q} where document_id = ${id}`);
        await set(a, sql`status = 'reported', http = 200, submitted_at = now() - interval '2 hours', attempts = 1`);
        await set(b, sql`status = 'warning', http = 202, submitted_at = now() - interval '90 minutes', attempts = 1, warnings = '["BR-KSA-08: seller ID"]'::jsonb`);
        await set(c, sql`status = 'rejected', http = 400, submitted_at = now() - interval '80 minutes', attempts = 1, errors = '["BR-KSA-37: building number"]'::jsonb`);
        await set(d, sql`status = 'error', http = 503, submitted_at = now() - interval '1 hour', attempts = 3, errors = '["ZATCA 503: Service Unavailable"]'::jsonb`);
        const today = { from: new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date()), to: "" };

        // 1. the period's figures
        const st = await zatcaStats(bid, today, TZ);
        expect(st).toMatchObject({ signed: 4, reported: 1, warning: 1, rejected: 1, pending: 1, notSigned: 0 });

        // 2. the device: failing (its last send got a 503 after its last accepted bill), with its counts
        const devices = await zatcaDevices(bid, today, TZ);
        const dev = devices.find((x) => x.id === U)!;
        expect(dev).toMatchObject({ health: "failing", in_range: 4, waiting: 1, rejected: 1, warnings: 1, down_http: 503, icv: 4 });
        expect(dev.down_since).not.toBeNull();

        // 3. alerts: rejected bills and the failing device
        const alerts = await zatcaAlerts(bid, business.settings, devices);
        expect(alerts.some((x) => x.tone === "red" && /rejected by ZATCA/.test(x.text))).toBe(true);
        expect(alerts.some((x) => /POS-1 .* can't reach ZATCA — HTTP 503/.test(x.text))).toBe(true);

        // 4. what ZATCA said, grouped by code, with hints
        const problems = await zatcaProblems(bid, today, TZ);
        expect(problems.map((x) => x.code).sort()).toEqual(["BR-KSA-08", "BR-KSA-37", "HTTP 503"]);
        expect(problems.find((x) => x.code === "BR-KSA-37")).toMatchObject({ rejected: true, bills: 1 });

        // 5. the bill list on every tab, and its counts
        const all = cleanBillFilter({});
        const counts = await zatcaBillCounts(bid, TZ, all);
        expect(counts).toMatchObject({ all: 4, waiting: 1, accepted: 2, warning: 1, rejected: 1, b2b_waiting: 0, not_signed: 0 });
        for (const t of BILL_TABS) await listZatcaBills(bid, TZ, { ...all, status: t });
        const rejected = await listZatcaBills(bid, TZ, { ...all, status: "rejected", unit: U });
        expect(rejected.rows.map((r) => r.document_id)).toEqual([c]);
        const view = billRowView(rejected.rows[0]!);
        expect(typeof view.doc_date).toBe("string");
        expect(view).toMatchObject({ sale_id: c, unit: "POS-1", icv: 3, errors: ["BR-KSA-37: building number"], has_cleared: false });
        const docNo = rejected.rows[0]!.doc_no!;
        expect((await listZatcaBills(bid, TZ, { ...all, q: docNo })).rows.map((r) => r.document_id)).toEqual([c]);

        // 6. a bill's details: chain ids and what to do
        const det = await zatcaBillDetail(bid, c);
        expect(det).toMatchObject({ icv: 3, status: "rejected", saleHref: `/sales/${c}`, unit: "POS-1" });
        expect(det.messages[0]).toMatchObject({ level: "error", code: "BR-KSA-37" });
        expect(det.messages[0]!.hint).toMatch(/national address/);

        // 7. chain check: in order, then a broken link is found
        expect(await zatcaChainCheck(bid, U)).toMatchObject({ ok: true, bills: 4 });
        await tx.execute(sql`update zatca_documents set pih = 'broken' where document_id = ${c}`);
        const broken = await zatcaChainCheck(bid, U);
        expect(broken.ok).toBe(false);
        expect(broken.problems[0]).toMatch(/counter 3\) does not point to the bill before it/);

        // 8. a bill with no signature after the device was set up shows on "Not signed"
        await tx.execute(sql`delete from zatca_documents where document_id = ${d}`);
        const ns = await listZatcaBills(bid, TZ, { ...all, status: "not_signed" });
        expect(ns.rows.map((r) => [r.document_id, r.status])).toEqual([[d, "not_signed"]]);
        expect((await zatcaStats(bid, today, TZ)).notSigned).toBe(1);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 60_000);
});
