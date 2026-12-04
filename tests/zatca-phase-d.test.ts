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
import { hoursLeft, leftWords } from "../src/lib/zatca/deadline";
import { testCertificate } from "./zatca-fixtures";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

describe("ZATCA 24-hour clock", () => {
  it("counts hours left on a waiting B2C bill only", () => {
    const now = Date.parse("2026-12-04T12:00:00Z");
    expect(hoursLeft({ kind: "simplified", status: "pending", signed_at: "2026-12-04T09:00:00Z" }, now)).toBe(21);
    expect(hoursLeft({ kind: "simplified", status: "error", signed_at: "2026-12-03T09:00:00Z" }, now)).toBe(-3);
    expect(hoursLeft({ kind: "standard", status: "pending", signed_at: "2026-12-04T09:00:00Z" }, now)).toBeNull();
    expect(hoursLeft({ kind: "simplified", status: "reported", signed_at: "2026-12-04T09:00:00Z" }, now)).toBeNull();
    expect([leftWords(21), leftWords(0.5), leftWords(-3)]).toEqual(["21 h left", "30 min left", "3 h late"]);
  });
});

const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("ZATCA Phase D monitoring", () => {
  it("deadline, trend, device link, queue health, the hourly watch (once per problem) and the platform rows", async () => {
    process.env.DB_CRED_KEY ||= btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const w = await import("../src/lib/services/zatca-watch");
    const { zatcaAlerts, zatcaDevices } = await import("../src/lib/services/zatca-monitor");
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
        const [unit] = await tx.insert(schema.zatcaUnits).values({ businessId: bid, env: "production", commonName: "POS-D", serialNumber: "1-Q|2-POS|3-D", orgUnit: "Main", privateKey: await seal(keyToHex(key)),
          productionToken: "dG9rZW4=", productionSecret: await seal("s3cret"), certificate: testCertificate(key), certExpiresAt: new Date(Date.now() + 5 * 86_400_000), status: "active", lastHash: FIRST_PIH }).returning();
        const U = unit!.id;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const [pcs] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const [vat15] = await tx.execute<{ id: number }>(sql`select id from tax_categories where business_id = ${bid} and name = 'VAT 15%'`);
        const V15 = Number(vat15!.id);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, tax_category_id) values (${bid}, 'Item D', 'T-ZD-1', ${pcs!.id}, false, ${V15}) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-ZD-1', 115) returning id`);
        const sell = async () => (await tx.transaction(async (x) => saveSaleTx(x as Tx, session, saleSchema.parse({
          id: null, status: "final", subType: "invoice", contactId: null, locationId: L, docDate: null,
          lines: [{ variationId: Number(v!.id), quantity: 1, unitPrice: 115, priceMode: "inclusive", taxCategoryId: V15 }],
          payments: [{ paymentMethodId: Number(cash!.id), amount: 115 }] })))).id;
        const [s1, s2, s3, s4] = [await sell(), await sell(), await sell(), await sell()];
        // s1 accepted, s2 rejected, s3 waiting 20 h (due soon), s4 waiting 30 h (late)
        await tx.execute(sql`update zatca_documents set status = 'reported', submitted_at = now() where document_id = ${s1}`);
        await tx.execute(sql`update zatca_documents set status = 'rejected', errors = '["BR-KSA-63: buyer address"]'::jsonb, updated_at = now() where document_id = ${s2}`);
        await tx.execute(sql`update zatca_documents set created_at = now() - interval '20 hours' where document_id = ${s3}`);
        await tx.execute(sql`update zatca_documents set created_at = now() - interval '30 hours', status = 'error', http = 503, submitted_at = now() where document_id = ${s4}`);
        const att = (doc: number, http: number, ms: number) => tx.execute(sql`insert into zatca_attempts (business_id, document_id, uuid, mode, http, status, ms) select ${bid}, ${doc}, uuid, 'reporting', ${http}, 'x', ${ms} from zatca_documents where document_id = ${doc}`);
        await att(s1, 200, 400); await att(s2, 400, 600); await att(s4, 503, 2000);

        // M2
        expect(await w.zatcaDeadline(bid)).toEqual({ dueSoon: 2, late: 1 });
        // M3: today has all four bills, by status now
        const trend = await w.zatcaTrend(bid, { from: "", to: "" }, "Asia/Riyadh");
        const tot = trend.reduce((a, d) => ({ accepted: a.accepted + d.accepted, rejected: a.rejected + d.rejected, waiting: a.waiting + d.waiting }), { accepted: 0, rejected: 0, waiting: 0 });
        expect(tot).toEqual({ accepted: 1, rejected: 1, waiting: 2 });
        expect(trend.some((d) => d.ms === 1000)).toBe(true);
        // M4: 3 sends, 2 got an answer about the bill (200, 400), 503 is the link
        expect((await w.zatcaDeviceLinks(bid)).get(U)).toMatchObject({ sends24: 3, ok24: 2, avg_ms: 1000 });
        // M5: the waiting bills' jobs; no watch tick yet → stale, which is an alert on a live device
        const q = await w.zatcaQueueHealth(bid);
        expect(q.queued).toBeGreaterThanOrEqual(2);
        expect(q.stale).toBe(true);
        const devices = await zatcaDevices(bid, { from: "", to: "" }, "Asia/Riyadh");
        expect((await zatcaAlerts(bid, business.settings, devices, q)).some((a) => a.text.includes("background run"))).toBe(true);
        await tx.execute(sql`insert into jobs (kind, class, status) values ('zatca_watch', 'light', 'done')`);
        const q2 = await w.zatcaQueueHealth(bid);
        expect([q2.stale, q2.agoMinutes]).toEqual([false, 0]);
        expect((await zatcaAlerts(bid, business.settings, devices, q2)).some((a) => a.text.includes("background run"))).toBe(false);

        // M1: the watch's items, then emailed once
        const items = await w.zatcaWatchItems(bid, "Asia/Riyadh");
        const keys = items.map((i) => i.key.split(":")[0]);
        expect(keys).toEqual(expect.arrayContaining(["rejected", "overdue", "cert"]));
        expect(items.find((i) => i.key.startsWith("rejected:"))!.text).toContain("BR-KSA-63");
        expect(items.find((i) => i.key.startsWith("cert:"))!.key.endsWith(":7")).toBe(true);
        // someone to tell: the user, on a system role, with an email
        await tx.execute(sql`update users set email = 'owner-d@example.test', is_active = true, allow_login = true, deleted_at = null where id = ${userRow.id}`);
        const [sys] = await tx.execute<{ id: number }>(sql`select id from roles where business_id = ${bid} and is_system order by id limit 1`);
        if (sys) await tx.execute(sql`insert into user_roles (user_id, role_id) values (${userRow.id}, ${sys.id}) on conflict do nothing`);
        const sent: { bid: number; to: string; subject: string; text: string }[] = [];
        const send = async (b: number, to: { email: string }, m: { subject: string; text: string }) => { sent.push({ bid: b, to: to.email, subject: m.subject, text: m.text }); };
        const r1 = await w.zatcaWatch(send, "https://app.test");
        const mine = sent.filter((x) => x.bid === bid);
        expect(mine.some((x) => x.to === "owner-d@example.test")).toBe(true);
        expect(mine[0]!.text).toContain("rejected by ZATCA");
        expect(mine[0]!.text).toContain("https://app.test/settings/zatca");
        expect((r1[bid] as { fresh: number }).fresh).toBe(items.length);
        sent.length = 0;
        const r2 = await w.zatcaWatch(send, "https://app.test");
        expect(sent.filter((x) => x.bid === bid)).toHaveLength(0);
        expect((r2[bid] as { fresh: number }).fresh).toBe(0);
        // a new problem → only that one is sent
        await tx.execute(sql`update zatca_documents set status = 'rejected', errors = '["BR-KSA-14: buyer ID"]'::jsonb, updated_at = now() where document_id = ${s1}`);
        await w.zatcaWatch(send, "https://app.test");
        const third = sent.filter((x) => x.bid === bid);
        expect(third.length).toBeGreaterThan(0);
        expect(third[0]!.text).toContain("BR-KSA-14");
        expect(third[0]!.text).not.toContain("BR-KSA-63");

        // M6
        const row = (await w.zatcaPlatformRows()).find((r) => r.business_id === bid)!;
        expect(row).toMatchObject({ live: 1, late: 1, rejected30: 2 });
        expect(row.certs[0]!.device).toBe("POS-D");
        expect(w.platformScore(row)).toBeGreaterThan(100);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 90_000);
});
