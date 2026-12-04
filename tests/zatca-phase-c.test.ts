import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { seedTaxPreset } from "../src/lib/services/seed-defaults";
import { seal, open } from "../src/lib/db/secret-box";
import { countryByCode } from "../src/lib/countries";
import { newPrivateKey, keyToHex } from "../src/lib/zatca/csr";
import { FIRST_PIH } from "../src/lib/zatca/ubl";
import { crc32, zipBytes, zipStream } from "../src/lib/zip";
import { testCertificate } from "./zatca-fixtures";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

/** Read a store-only ZIP back: names and contents (checks the CRC of each file). */
function unzip(b: Uint8Array) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const end = b.length - 22;
  expect(v.getUint32(end, true)).toBe(0x06054b50);
  const n = v.getUint16(end + 10, true);
  let p = v.getUint32(end + 16, true);
  const out: Record<string, string> = {};
  for (let i = 0; i < n; i++) {
    expect(v.getUint32(p, true)).toBe(0x02014b50);
    const crc = v.getUint32(p + 16, true), size = v.getUint32(p + 20, true), nameLen = v.getUint16(p + 28, true), off = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nameLen));
    const lnl = v.getUint16(off + 26, true), extra = v.getUint16(off + 28, true);
    const data = b.subarray(off + 30 + lnl + extra, off + 30 + lnl + extra + size);
    expect(crc32(data)).toBe(crc);
    out[name] = new TextDecoder().decode(data);
    p += 46 + nameLen;
  }
  return out;
}
async function readAll(s: ReadableStream<Uint8Array>) {
  const parts: Uint8Array[] = []; const r = s.getReader();
  for (;;) { const x = await r.read(); if (x.done) break; parts.push(x.value); }
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

describe("ZIP writer", () => {
  it("CRC-32 matches the standard check value", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });
  it("writes a ZIP that reads back, and that the system unzip accepts", async () => {
    const files = [{ name: "index.csv", data: "a,b\r\n1,2\r\n" }, { name: "Olaya shop/INV-1_ab.xml", data: "<Invoice>مرحبا</Invoice>" }];
    const bytes = zipBytes(files);
    expect(unzip(bytes)).toEqual({ "index.csv": "a,b\r\n1,2\r\n", "Olaya shop/INV-1_ab.xml": "<Invoice>مرحبا</Invoice>" });
    const streamed = await readAll(zipStream((async function* () { yield* files; })()));
    expect(unzip(streamed)).toEqual(unzip(bytes));
    let tool = true; try { execFileSync("unzip", ["-v"], { stdio: "ignore" }); } catch { tool = false; }
    if (tool) {
      const f = join(mkdtempSync(join(tmpdir(), "zip-")), "t.zip"); writeFileSync(f, bytes);
      expect(execFileSync("unzip", ["-t", f]).toString()).toContain("No errors detected");
    }
  });
});

const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("ZATCA Phase C: renew the certificate, XML archive", () => {
  it("renews keeping the device's counter and chain, and archives the period's XML", async () => {
    process.env.DB_CRED_KEY ||= btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const { zatcaRenew } = await import("../src/lib/services/zatca");
    const { zatcaArchiveFiles, zatcaArchiveSummary, cleanArchiveFilter } = await import("../src/lib/services/zatca-archive");
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    const realFetch = globalThis.fetch;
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
        const key = newPrivateKey();
        const [unit] = await tx.insert(schema.zatcaUnits).values({ businessId: bid, env: "simulation", commonName: "POS-C", serialNumber: "1-Q|2-POS|3-C", orgUnit: "Main", privateKey: await seal(keyToHex(key)),
          productionToken: "dG9rZW4=", productionSecret: await seal("s3cret"), certificate: testCertificate(key), certExpiresAt: new Date("2026-12-20"), status: "active", lastHash: FIRST_PIH }).returning();
        const U = unit!.id;

        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const [pcs] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const [vat15] = await tx.execute<{ id: number }>(sql`select id from tax_categories where business_id = ${bid} and name = 'VAT 15%'`);
        const V15 = Number(vat15!.id);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, tax_category_id) values (${bid}, 'Item C', 'T-ZC-1', ${pcs!.id}, false, ${V15}) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-ZC-1', 115) returning id`);
        const sp = <T,>(f: (t: Tx) => Promise<T>) => tx.transaction(async (x) => f(x as Tx));
        const sell = async () => (await sp((t) => saveSaleTx(t, session, saleSchema.parse({
          id: null, status: "final", subType: "invoice", contactId: null, locationId: L, docDate: null,
          lines: [{ variationId: Number(v!.id), quantity: 1, unitPrice: 115, priceMode: "inclusive", taxCategoryId: V15 }],
          payments: [{ paymentMethodId: Number(cash!.id), amount: 115 }] })))).id;

        // 1. two bills signed with the old certificate
        const s1 = await sell(); const s2 = await sell();
        const before = (await tx.execute<{ icv: number; last_hash: string }>(sql`select icv::int, last_hash from zatca_units where id = ${U}`))[0]!;
        expect(before.icv).toBe(2);

        // 2. renew: a wrong OTP changes nothing; the right one swaps the key and certificate, keeps the counter and chain
        const newCert = testCertificate(newPrivateKey());
        const calls: { url: string; method: string; otp: string | null; body: string }[] = [];
        globalThis.fetch = (async (u: string, init: RequestInit) => {
          const otp = new Headers(init.headers).get("OTP");
          calls.push({ url: String(u), method: String(init.method), otp, body: String(init.body) });
          return otp === "123345" ? Response.json({ binarySecurityToken: btoa(newCert), secret: "n3w-secret", requestID: 1 })
            : Response.json({ code: "Invalid-OTP", message: "Invalid OTP" }, { status: 400 });
        }) as typeof fetch;
        await expect(zatcaRenew(bid, userRow.id, { unitId: U, otp: "12a" })).rejects.toThrow(/6 digits/);
        await expect(zatcaRenew(bid, userRow.id, { unitId: U, otp: "999999" })).rejects.toThrow();
        expect((await tx.execute<{ certificate: string }>(sql`select certificate from zatca_units where id = ${U}`))[0]!.certificate).toBe(unit!.certificate);
        const r = await zatcaRenew(bid, userRow.id, { unitId: U, otp: "123345" });
        expect(r.device).toBe("POS-C");
        const last = calls.at(-1)!;
        expect([last.method, last.otp, last.url.endsWith("/production/csids")]).toEqual(["PATCH", "123345", true]);
        expect(JSON.parse(last.body)).toHaveProperty("csr");
        const after = (await tx.execute<{ icv: number; last_hash: string; certificate: string; private_key: string; production_secret: string; status: string }>(sql`
          select icv::int, last_hash, certificate, private_key, production_secret, status from zatca_units where id = ${U}`))[0]!;
        expect([after.icv, after.last_hash, after.status]).toEqual([before.icv, before.last_hash, "active"]);
        expect(after.certificate).toBe(newCert);
        expect(after.private_key).not.toBe(unit!.privateKey);
        expect(await open(after.production_secret)).toBe("n3w-secret");
        const [log] = await tx.execute<{ n: number }>(sql`select count(*)::int as n from audit_logs where business_id = ${bid} and entity = 'zatca' and action = 'renewed'`);
        if (process.env.APP_RUNTIME === "desktop") expect(log!.n).toBe(1);

        // 3. the next bill goes on the same device: counter 3, chained to bill 2
        const s3 = await sell();
        const z3 = (await tx.execute<{ icv: number; pih: string; unit_id: number }>(sql`select icv::int, pih, unit_id::int from zatca_documents where document_id = ${s3}`))[0]!;
        expect([z3.icv, z3.pih, z3.unit_id]).toEqual([3, before.last_hash, U]);

        // 4. archive: one B2B cleared, one rejected
        await tx.execute(sql`update zatca_documents set kind = 'standard', status = 'cleared', cleared_xml = '<Invoice>cleared by ZATCA</Invoice>' where document_id = ${s1}`);
        await tx.execute(sql`update zatca_documents set status = 'rejected' where document_id = ${s2}`);
        const f = cleanArchiveFilter({ which: "zatca" });
        const sum = await zatcaArchiveSummary(bid, "Asia/Riyadh", f);
        expect(sum).toMatchObject({ bills: 3, b2b: 1, b2c: 2, rejected: 1, tooMany: false });
        const files = async (which: string) => { const out: Record<string, string> = {}; for await (const e of zatcaArchiveFiles(bid, "Asia/Riyadh", cleanArchiveFilter({ which }), 2)) out[e.name] = String(e.data); return out; };
        const zf = await files("zatca");
        const names = Object.keys(zf);
        expect(names).toHaveLength(4);
        expect(names.at(-1)).toBe("index.csv");
        const no = async (id: number) => (await tx.execute<{ doc_no: string }>(sql`select doc_no from documents where id = ${id}`))[0]!.doc_no;
        const [n1, n2, n3] = [await no(s1), await no(s2), await no(s3)];
        const b1 = names.find((n) => n.includes(`/${n1}_`))!;
        expect(zf[b1]).toBe("<Invoice>cleared by ZATCA</Invoice>");
        expect(zf[names.find((n) => n.includes(`/${n3}_`))!]).toContain("<Invoice");
        const idx = zf["index.csv"]!.split("\r\n").filter(Boolean);
        expect(idx).toHaveLength(4);
        expect(idx.find((l) => l.startsWith(`${n2},`))).toContain("Rejected");
        expect(idx.find((l) => l.startsWith(`${n1},`))).toContain(",B2B,");
        // "both": the B2B bill gets ours and ZATCA's
        const both = await files("both");
        expect(Object.keys(both)).toHaveLength(5);
        expect(Object.keys(both).some((n) => n.endsWith(".cleared.xml"))).toBe(true);
        // the stream makes a valid ZIP
        const zip = unzip(await readAll(zipStream(zatcaArchiveFiles(bid, "Asia/Riyadh", f))));
        expect(Object.keys(zip)).toEqual(names);
        // a shop filter that matches nothing
        expect((await zatcaArchiveSummary(bid, "Asia/Riyadh", cleanArchiveFilter({ loc: 999999 }))).bills).toBe(0);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      globalThis.fetch = realFetch;
      await client.end();
    }
  }, 60_000);
});
