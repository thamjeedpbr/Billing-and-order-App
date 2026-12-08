import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";

/**
 * docs/36 §9 — ZATCA across a PC and the website, with the website's real services behind a stubbed network:
 *   1. a bill the PC signed goes up with its unit (no private key) and shows on the website as signed on that PC;
 *   2. the website never counts it as "not signed" nor signs it again;
 *   3. still waiting an hour later (the PC offline), the website sends the same signed XML with the PC's login;
 *   4. ZATCA's answer comes down to the PC (status, the send, its own job stopped) and is acknowledged.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  for (let n = 0; ; n++) { const v = await fn(); if (ok(v) || n > 100) return v; await new Promise((r) => setTimeout(r, 100)); }
}
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("ZATCA cloud copy (PC → website → PC)", () => {
  it("copies a PC's signed bill up, sends it when overdue, and brings ZATCA's answer down", async () => {
    process.env.DB_CRED_KEY ||= btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const stamp = Date.now();
    const names = { web: `bo_zweb_${stamp}`, pc: `bo_zpc_${stamp}` };
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    for (const n of Object.values(names)) await admin.unsafe(`create database ${n}`);
    process.env.DATABASE_URL = dbUrl(names.web);
    process.env.DATABASE_DIRECT_URL = dbUrl(names.web);
    const { privateKey } = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    process.env.LICENCE_PRIVATE_KEY = Buffer.from(await crypto.subtle.exportKey("pkcs8", privateKey)).toString("base64");
    const web = postgres(dbUrl(names.web), { max: 2, onnotice: () => {} });
    const pc = postgres(dbUrl(names.pc), { max: 2, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { setNode } = await import("../src/lib/sync/node");
      const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
      const { getControlDb } = await import("../src/lib/db/client");
      const lic = await import("../src/lib/services/licensing");
      const { syncPull, syncPush } = await import("../src/lib/services/sync");
      const { syncZatca, queueOverduePcBills } = await import("../src/lib/services/zatca-remote");
      const { zatcaSubmitOne, MISSING_SQL, zatcaSignTx, zatcaOverview } = await import("../src/lib/services/zatca");
      const { listZatcaBills, cleanBillFilter } = await import("../src/lib/services/zatca-monitor");
      const { zatcaUpBody } = await import("../src/lib/sync/zatca-wire");
      const { runSync } = await import("../src/lib/sync/client");
      const { seal } = await import("../src/lib/db/secret-box");
      const { drizzle } = await import("drizzle-orm/postgres-js");
      const s = await import("../src/lib/db/schema");
      const { sql } = await import("drizzle-orm");

      await migrateDatabase(web);
      const db = await getControlDb();
      await seedPermissionRegistry(db as never);
      await migrateDatabase(pc);
      await pc`update sync_meta set value = 'L' where key = 'node'`;
      await seedPermissionRegistry(drizzle(pc, { schema: s, casing: "snake_case" }) as never);

      const [biz] = await db.insert(s.businesses).values({ name: "Riyadh Shop" }).returning();
      await provisionBusiness(db as never, biz!.id);
      await db.insert(s.locations).values({ businessId: biz!.id, name: "Counter" });
      await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: biz!.id, username: "owner", firstName: "O" });
      const [plan] = await db.insert(s.plans).values({ name: "Sync", setups: ["per_pc"], checkinDays: 30, graceDays: 15, devicesIncluded: 3 }).returning();
      await db.insert(s.subscriptions).values({ businessId: biz!.id, planId: plan!.id, status: "active", periodEnd: new Date(Date.now() + 365 * 86400_000), devicesAllowed: 3 });
      const key = await lic.createActivationKey(biz!.id, { usesAllowed: 3, expiresAt: null, note: null }, null);
      const a = await lic.activateWithKey(key, { machineHash: "a".repeat(64), name: "Till 1", platform: "win32", appVersion: "0.1.0" });
      await setNode(pc, a.nodeCode!);

      // the network: /api/sync/* straight into the services (as the routes do); anything else is ZATCA, which reports
      const zatcaCalls: Array<{ url: string; auth: string }> = [];
      vi.stubGlobal("fetch", async (u: URL | string, init: RequestInit) => {
        const headers = init.headers as Record<string, string>;
        if (!String(u).includes("/api/sync/")) {
          zatcaCalls.push({ url: String(u), auth: headers.Authorization ?? "" });
          return Response.json({ validationResults: { status: "PASS", warningMessages: [], errorMessages: [] }, reportingStatus: "REPORTED" }, { status: 200 });
        }
        const token = String(headers.Authorization).replace("Bearer ", "");
        const body = JSON.parse(String(init.body));
        try {
          const out = String(u).endsWith("/api/sync/pull") ? await syncPull(token, body)
            : String(u).endsWith("/api/sync/zatca") ? await syncZatca(token, zatcaUpBody.parse(body))
            : await syncPush(token, body.changes);
          return Response.json({ ok: true, ...JSON.parse(JSON.stringify(out)) });
        } catch (e) { return Response.json({ ok: false, error: (e as Error).message }, { status: 400 }); }
      });
      const opts = { appUrl: "https://erp.example.test", token: a.token };
      let r = await runSync(pc, opts);
      for (let n = 0; r.phase === "download" && n < 10; n++) r = await runSync(pc, opts);
      expect(r).toMatchObject({ ok: true, phase: "synced" });

      // on the PC: its own unit and a bill it signed (as zatcaSignTx leaves it: signed, its send job queued)
      const [p] = await pc<{ bid: string; loc: string; user: string }[]>`select b.id::text as bid, (select id::text from locations where name = 'Counter') as loc,
        (select id::text from users where username = 'owner') as user from businesses b`;
      const [unit] = await pc<{ id: string }[]>`insert into zatca_units (business_id, location_id, env, common_name, serial_number, org_unit, private_key, status, icv, last_hash,
          certificate, production_token, production_secret, cert_expires_at)
        values (${p!.bid}, ${p!.loc}, 'production', 'POS-TILL1', '1-Q|2-POS|3-T1', 'Riyadh', ${await seal("pc-private-key")}, 'active', 1, 'h1',
          'CERT', 'PCTOKEN', ${await seal("pc-secret")}, now() + interval '300 days') returning id::text`;
      const [bill] = await pc<{ id: string; uid: string }[]>`insert into documents (public_id, business_id, type, status, location_id, doc_no, grand_total, tax_amount, created_by, doc_date)
        values (${crypto.randomUUID()}, ${p!.bid}, 'sale', 'final', ${p!.loc}, 'S1-0001', '115', '15', ${p!.user}, now()) returning id::text, uid::text`;
      const billUuid = crypto.randomUUID();
      await pc`insert into zatca_documents (document_id, business_id, unit_id, kind, doc_type, uuid, icv, pih, hash, qr, xml, status)
        values (${bill!.id}, ${p!.bid}, ${unit!.id}, 'simplified', 'invoice', ${billUuid}, 1, 'pih0', 'h1', 'QRPC', '<Invoice/>', 'pending')`;
      await pc`insert into jobs (kind, class, payload, business_id, max_attempts, idempotency_key, run_after)
        values ('zatca_submit', 'light', ${JSON.stringify({ documentId: Number(bill!.id) })}::text::jsonb, ${p!.bid}, 10, ${`zatca:${bill!.id}`}, now() + interval '1 day')`;

      // 1. one sync run: the bill goes up (generic sync), then its ZATCA record and unit
      let runs = 0;
      const zw = await until(async () => { runs++; await runSync(pc, opts); return web<{ document_id: string; node: string; status: string; uuid: string; send_after: Date | null }[]>`
        select z.document_id::text, z.node, z.status, z.uuid::text, z.send_after from zatca_documents z join documents d on d.id = z.document_id where d.uid = ${bill!.uid}`; }, (x) => x.length > 0);
      expect(zw[0]).toMatchObject({ node: "S1", status: "pending", uuid: billUuid });
      expect(runs).toBe(1); // the bill and its ZATCA record go up in the same run
      expect(zw[0]!.send_after).not.toBeNull(); // the PC's own send time came along
      const [wu] = await web<{ node: string; node_name: string; private_key: string; production_token: string; location_id: string | null; icv: number }[]>`
        select node, node_name, private_key, production_token, location_id::text, icv::int from zatca_units where node is not null`;
      expect(wu).toMatchObject({ node: "S1", node_name: "Till 1", private_key: "", production_token: "PCTOKEN", icv: 1 });
      expect(wu!.location_id).not.toBeNull(); // the shop, matched by its uid
      const docId = Number(zw[0]!.document_id);

      // shown on the website as signed on that PC (Bills tab, PC filter, the PCs' units)
      const view = await zatcaOverview(biz!.id);
      expect(view.units).toHaveLength(0);
      expect(view.pcUnits.map((u) => u.node)).toEqual(["S1"]);
      const list = await listZatcaBills(biz!.id, "Asia/Riyadh", cleanBillFilter({ node: "S1" }));
      expect(list.rows.map((x) => [x.doc_no, x.node, x.node_name])).toEqual([["S1-0001", "S1", "Till 1"]]);
      expect((await listZatcaBills(biz!.id, "Asia/Riyadh", cleanBillFilter({ node: "here" }))).total).toBe(0);

      // 2. the website has its own unit too: the PC's bill is not "missing" and is never signed here
      await db.insert(s.zatcaUnits).values({ businessId: biz!.id, env: "production", commonName: "WEB", serialNumber: "1-Q|2-WEB|3-1", orgUnit: "Web", privateKey: await seal("x"),
        status: "active", certificate: "CERT", productionToken: "WEBTOKEN", productionSecret: await seal("web-secret"), createdAt: new Date(Date.now() - 86400_000) });
      const [miss] = await db.execute<{ n: number }>(sql`select count(*)::int as n from documents d where ${MISSING_SQL(biz!.id)} and d.id = ${docId}`);
      expect(miss!.n).toBe(0);
      await web`delete from zatca_documents where document_id = ${docId}`; // even with no copy yet, signing refuses a PC's bill
      expect(await db.transaction((tx) => zatcaSignTx(tx as never, biz!.id, docId))).toBeNull();
      // the PC sends it again next time it changes; here: force it up again
      await pc`update zatca_documents set up_at = null`;
      await pc`delete from sync_meta where key = 'zatca.up.units'`;
      await until(async () => { await runSync(pc, opts); return web`select 1 from zatca_documents where document_id = ${docId}`; }, (x) => x.length > 0);

      // 3. not due yet → nothing queued; an hour after its send time → the website sends it with the PC's login
      expect((await queueOverduePcBills()).queued).toBe(0);
      await web`update zatca_documents set created_at = now() - interval '3 hours', send_after = now() - interval '2 hours' where document_id = ${docId}`;
      await queueOverduePcBills();
      const [job] = await web<{ kind: string }[]>`select kind from jobs where idempotency_key = ${`zatca:${docId}`} and status = 'queued'`;
      expect(job?.kind).toBe("zatca_submit");
      await zatcaSubmitOne(docId, biz!.id);
      expect(zatcaCalls.at(-1)!.auth).toBe(`Basic ${btoa("PCTOKEN:pc-secret")}`); // the PC's login, not the website's unit
      const [sent] = await web<{ status: string; changed: Date | null }[]>`select status, cloud_changed_at as changed from zatca_documents where document_id = ${docId}`;
      expect(sent).toMatchObject({ status: "reported" });
      expect(sent!.changed).not.toBeNull();

      // a stale "pending" from the PC doesn't undo the answer the PC hasn't heard yet
      await pc`update zatca_documents set updated_at = now(), up_at = null`;
      // 4. the next PC run takes the answer: reported, the website's send in its history, its own job done — then acks it
      await runSync(pc, opts);
      const [zp] = await pc<{ status: string }[]>`select status from zatca_documents where document_id = ${bill!.id}`;
      expect(zp!.status).toBe("reported");
      expect((await pc`select node from zatca_attempts where document_id = ${bill!.id}`).map((x) => x.node)).toEqual(["W"]);
      expect((await pc`select status from jobs where idempotency_key = ${`zatca:${bill!.id}`}`)[0]!.status).toBe("done");
      expect((await web`select status from zatca_documents where document_id = ${docId}`)[0]!.status).toBe("reported");
      await runSync(pc, opts);
      const [told] = await web<{ ok: boolean }[]>`select node_told_at >= cloud_changed_at as ok from zatca_documents where document_id = ${docId}`;
      expect(told!.ok).toBe(true);
      // the website's send isn't echoed back up as the PC's own
      expect((await web`select count(*)::int as n from zatca_attempts where document_id = ${docId}`)[0]!.n).toBe(1);
      // the private key never left the PC
      expect((await web`select count(*)::int as n from zatca_units where private_key like 'v1.%' and node is not null`)[0]!.n).toBe(0);
    } finally {
      vi.unstubAllGlobals();
      await web.end(); await pc.end();
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 120_000);
});
