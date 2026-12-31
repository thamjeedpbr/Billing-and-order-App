import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";

vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));

/**
 * A PC's sync runs (docs/18 §B3b) against the website's real sync services — the HTTP hop replaced by a direct call:
 * an activated PC downloads its business in pages, stock on hand is rebuilt from the synced movements, what the PC
 * makes goes up, what the website changes comes down, a blocked PC is refused, and a PC that already has data of its
 * own is not mixed into the cloud business.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
// a change goes out once every older transaction on the server has finished — another test's can hold it a moment
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  for (let n = 0; ; n++) { const v = await fn(); if (ok(v) || n > 100) return v; await new Promise((r) => setTimeout(r, 100)); }
}
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("PC sync runs", () => {
  it("downloads, uploads, pulls, and refuses what it must", async () => {
    const stamp = Date.now();
    const names = { web: `bo_cweb_${stamp}`, pc: `bo_cpc_${stamp}`, pc2: `bo_cpc2_${stamp}` };
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    for (const n of Object.values(names)) await admin.unsafe(`create database ${n}`);
    process.env.DATABASE_URL = dbUrl(names.web);
    process.env.DATABASE_DIRECT_URL = dbUrl(names.web);
    const { privateKey } = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    process.env.LICENCE_PRIVATE_KEY = Buffer.from(await crypto.subtle.exportKey("pkcs8", privateKey)).toString("base64");
    const web = postgres(dbUrl(names.web), { max: 2, onnotice: () => {} });
    const pc = postgres(dbUrl(names.pc), { max: 2, onnotice: () => {} });
    const pc2 = postgres(dbUrl(names.pc2), { max: 2, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { setNode } = await import("../src/lib/sync/node");
      const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
      const { getControlDb } = await import("../src/lib/db/client");
      const lic = await import("../src/lib/services/licensing");
      const { syncPull, syncPush } = await import("../src/lib/services/sync");
      const { runSync, syncStatus, pendingLocal } = await import("../src/lib/sync/client");
      const { drizzle } = await import("drizzle-orm/postgres-js");
      const s = await import("../src/lib/db/schema");
      const { eq } = await import("drizzle-orm");

      await migrateDatabase(web);
      const db = await getControlDb();
      await seedPermissionRegistry(db as never);
      for (const x of [pc, pc2]) {
        await migrateDatabase(x);
        await x`update sync_meta set value = 'L' where key = 'node'`;
        await seedPermissionRegistry(drizzle(x, { schema: s, casing: "snake_case" }) as never);
      }
      // the business on the website, with a product in stock
      const [ae] = await web<{ id: number }[]>`select id::int as id from countries where code = 'AE'`;
      const [biz] = await db.insert(s.businesses).values({ name: "Cloud Shop", countryId: ae!.id, currencyCode: "AED", timeZone: "Asia/Dubai" }).returning();
      await provisionBusiness(db as never, biz!.id);
      const [loc] = await db.insert(s.locations).values({ businessId: biz!.id, name: "Counter" }).returning();
      const [owner] = await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: biz!.id, username: "owner", firstName: "O" }).returning();
      const [unit] = await db.select({ id: s.units.id }).from(s.units).where(eq(s.units.businessId, biz!.id)).limit(1);
      const [prod] = await web<{ id: string }[]>`insert into products (business_id, name, sku, unit_id) values (${biz!.id}, 'Rice 1kg', 'R1', ${unit!.id}) returning id::text`;
      const [vari] = await web<{ id: string; uid: string }[]>`insert into variations (business_id, product_id, sku) values (${biz!.id}, ${prod!.id}, 'R1') returning id::text, uid::text`;
      await web`insert into stock_movements (business_id, location_id, variation_id, product_id, type, quantity, moved_at) values (${biz!.id}, ${loc!.id}, ${vari!.id}, ${prod!.id}, 'opening', '25', now())`;
      await web`insert into stock_movements (business_id, location_id, variation_id, product_id, type, quantity, moved_at) values (${biz!.id}, ${loc!.id}, ${vari!.id}, ${prod!.id}, 'sale', '-3.5', now())`;

      // a plan with cloud sync, and this PC activated with a key
      const [plan] = await db.insert(s.plans).values({ name: "Sync", setups: ["per_pc"], checkinDays: 30, graceDays: 15, devicesIncluded: 3 }).returning();
      await db.insert(s.subscriptions).values({ businessId: biz!.id, planId: plan!.id, status: "active", periodEnd: new Date(Date.now() + 365 * 86400_000), devicesAllowed: 3 });
      const key = await lic.createActivationKey(biz!.id, { usesAllowed: 3, expiresAt: null, note: null }, null);
      const a = await lic.activateWithKey(key, { machineHash: "a".repeat(64), name: "Till 1", platform: "win32", appVersion: "0.1.0" });
      await setNode(pc, a.nodeCode!);

      // the network: /api/sync/* straight into the services, as the routes do
      vi.stubGlobal("fetch", async (u: URL | string, init: RequestInit) => {
        const token = String((init.headers as Record<string, string>).Authorization).replace("Bearer ", "");
        const body = JSON.parse(String(init.body));
        try {
          const out = String(u).endsWith("/api/sync/pull") ? await syncPull(token, body) : await syncPush(token, body.changes, body.links, body.linksDone);
          return Response.json({ ok: true, ...JSON.parse(JSON.stringify(out)) });
        } catch (e) { return Response.json({ ok: false, error: (e as Error).message }, { status: 400 }); }
      });
      const opts = { appUrl: "https://erp.example.test", token: a.token };

      // 1. first runs: the download (resumable; usually one run), then synced
      let r = await runSync(pc, opts);
      for (let n = 0; r.phase === "download" && n < 10; n++) r = await runSync(pc, opts);
      expect(r).toMatchObject({ ok: true, phase: "synced", conflicts: 0 });
      expect((await syncStatus(pc)).downloaded).toBe(true);
      expect((await pc`select count(*)::int as n from businesses`)[0]!.n).toBe(1);
      // stock on hand rebuilt here from the movements (stock_levels itself is never synced)
      const [lvl] = await pc<{ q: string }[]>`select qty_on_hand::text as q from stock_levels where variation_id = (select id from variations where uid = ${vari!.uid})`;
      expect(Number(lvl!.q)).toBe(21.5);

      // 2. the PC sells 2 (its own movement) and takes a payment → both reach the website; stock there follows
      const [pv] = await pc<{ id: string; product_id: string; bid: string }[]>`select id::text, product_id::text, business_id::text as bid from variations where uid = ${vari!.uid}`;
      const [pl] = await pc<{ id: string }[]>`select id::text from locations where name = 'Counter'`;
      await pc`insert into stock_movements (business_id, location_id, variation_id, product_id, type, quantity, moved_at) values (${pv!.bid}, ${pl!.id}, ${pv!.id}, ${pv!.product_id}, 'sale', '-2', now())`;
      const [pm] = await pc<{ id: string }[]>`select id::text from payment_methods order by id limit 1`;
      const [pu] = await pc<{ id: string }[]>`select id::text from users where username = 'owner'`;
      const [pay] = await pc<{ uid: string }[]>`insert into payments (business_id, direction, payment_method_id, amount, paid_at, created_by) values (${pv!.bid}, 'in', ${pm!.id}, '500', now(), ${pu!.id}) returning uid::text`;
      expect(await pendingLocal(pc)).toBe(true); // the shell's 3-second local check sees it before any internet call
      let pushed = 0;
      r = await until(() => runSync(pc, opts), (x) => (pushed += x.pushed) >= 2 || !x.ok);
      expect(r.ok).toBe(true);
      expect(pushed).toBe(2);
      expect(await pendingLocal(pc)).toBe(false);
      // where the website pings this PC (near-instant sync): a company-scoped, signed topic
      if (process.env.NEXT_PUBLIC_SUPABASE_URL) expect(r.live?.topic).toMatch(new RegExp(`^sync-${biz!.id}-[0-9a-f]{32}$`));
      expect((await web`select origin_node from payments where uid = ${pay!.uid}`)[0]!.origin_node).toBe("S1");
      expect((await web`select qty_on_hand::text as q from stock_levels where variation_id = ${vari!.id}`)[0]!.q).toMatch(/^19\.5/);

      // 3. the website renames the product → the PC gets it; its own rows don't come back
      await web`update products set name = 'Rice 1 kg bag' where id = ${prod!.id}`;
      r = await until(() => runSync(pc, opts), (x) => x.pulled > 0 || !x.ok);
      expect(r).toMatchObject({ ok: true, pulled: 1, pushed: 0 });
      expect((await pc`select name from products where id = ${pv!.product_id}`)[0]!.name).toBe("Rice 1 kg bag");

      // 3b. the business's country reaches the PC; a PC downloaded before it travelled (no country, no refresh recorded)
      // takes the business row once more on its next run — and only once
      const country = async () => (await pc<{ c: number | null }[]>`select country_id::int as c from businesses`)[0]!.c;
      expect(await country()).toBe(ae!.id);
      await pc.begin(async (tx) => { await tx`select set_config('app.sync_origin', 'W', true)`; await tx`update businesses set country_id = null`; });
      await pc`update sync_meta set value = (value::jsonb - 'refreshed')::text where key = 'sync.state'`;
      r = await runSync(pc, opts);
      expect(r).toMatchObject({ ok: true, pushed: 0 });
      expect(await country()).toBe(ae!.id);
      expect(JSON.parse((await pc<{ v: string }[]>`select value as v from sync_meta where key = 'sync.state'`)[0]!.v).refreshed).toBe(13);
      expect((await runSync(pc, opts)).pulled).toBe(0);

      // 3c. an asset bought on the website reaches the PC on the PC's own ledger; a PC that took it before it knew the
      // column (its app not updated yet) has it as a cost with no category, and gets it right once it is updated
      const [led] = await web<{ id: string; uid: string }[]>`insert into ledgers (business_id, name, group_key) values (${biz!.id}, 'Computers', 'fixed_assets') returning id::text, uid::text`;
      const [bought] = await web<{ uid: string }[]>`insert into documents (public_id, business_id, type, status, doc_no, doc_date, created_by, subtotal, tax_amount, grand_total, asset_ledger_id)
        values (${`asset-${biz!.id}`}, ${biz!.id}, 'expense', 'final', 'EXP-A1', now(), ${owner!.id}, '59000', '9000', '59000', ${led!.id}) returning uid::text`;
      const onPc = async () => (await pc<{ l: string | null; uid: string | null }[]>`select l.name as l, l.uid::text as uid from documents d left join ledgers l on l.id = d.asset_ledger_id where d.uid = ${bought!.uid}`)[0];
      await until(async () => { r = await runSync(pc, opts); return onPc(); }, (x) => !!x || !r.ok);
      expect(await onPc()).toEqual({ l: "Computers", uid: led!.uid });
      await pc.begin(async (tx) => { await tx`select set_config('app.sync_origin', 'W', true)`; await tx`update documents set asset_ledger_id = null where uid = ${bought!.uid}`; });
      await pc`update sync_meta set value = jsonb_set(value::jsonb, '{refreshed}', '1')::text where key = 'sync.state'`;
      expect(await runSync(pc, opts)).toMatchObject({ ok: true, pulled: 7, pushed: 0, conflicts: 0 }); // the asset, the two repair charges (REFRESH 4 and 5) and the shop (10)
      expect((await onPc())!.uid).toBe(led!.uid);
      expect((await runSync(pc, opts)).pulled).toBe(0); // only once

      // 3d. and one bought on the PC reaches the website on the website's ledger
      const [pcLed] = await pc<{ id: string }[]>`select id::text from ledgers where uid = ${led!.uid}`;
      const [pcBuy] = await pc<{ uid: string }[]>`insert into documents (public_id, business_id, type, status, doc_no, doc_date, created_by, subtotal, tax_amount, grand_total, asset_ledger_id)
        values (${`asset-pc-${biz!.id}`}, ${pv!.bid}, 'expense', 'final', 'EXP-S1-A1', now(), ${pu!.id}, '100', '0', '100', ${pcLed!.id}) returning uid::text`;
      r = await until(() => runSync(pc, opts), (x) => x.pushed > 0 || !x.ok);
      expect(r.ok).toBe(true);
      expect((await web`select asset_ledger_id::text as l from documents where uid = ${pcBuy!.uid}`)[0]!.l).toBe(led!.id);

      // 3e. an asset and its depreciation, posted on the website, reach the PC; a PC that had no tables for them yet
      // (its app not updated) gets them once it is updated — and only once
      const [fa] = await web<{ id: string; uid: string }[]>`insert into fixed_assets (business_id, ledger_id, name, cost, in_use_from, method, life_years, created_by)
        values (${biz!.id}, ${led!.id}, 'Till computer', '50000', '2026-04-01', 'straight', 5, ${owner!.id}) returning id::text, uid::text`;
      const [jv] = await web<{ id: string }[]>`insert into journals (business_id, doc_no, journal_date, total, created_by) values (${biz!.id}, 'JV-DEP-1', now(), '833.33', ${owner!.id}) returning id::text`;
      await web`insert into journal_lines (journal_id, line_no, dr_key, cr_key, amount) values (${jv!.id}, 1, 'sys:depreciation', ${`ledger:${led!.id}`}, '833.33')`;
      await web`insert into depreciation_entries (business_id, asset_id, month, amount, journal_id) values (${biz!.id}, ${fa!.id}, '2026-04-01', '833.33', ${jv!.id})`;
      const assetOnPc = async () => (await pc<{ name: string; l: string; amount: string; cr: boolean }[]>`select f.name, l.uid::text as l, e.amount::float::text as amount, jl.cr_key = 'ledger:' || l.id as cr from fixed_assets f
        join ledgers l on l.id = f.ledger_id join depreciation_entries e on e.asset_id = f.id join journal_lines jl on jl.journal_id = e.journal_id where f.uid = ${fa!.uid}`)[0];
      await until(async () => { r = await runSync(pc, opts); return assetOnPc(); }, (x) => !!x || !r.ok);
      const there = { name: "Till computer", l: led!.uid, amount: "833.33", cr: true };
      expect(await assetOnPc()).toEqual(there);
      await pc.begin(async (tx) => { await tx`select set_config('app.sync_origin', 'W', true)`; await tx`delete from depreciation_entries`; await tx`delete from fixed_assets`; });
      await pc`update sync_meta set value = jsonb_set(value::jsonb, '{refreshed}', '2')::text where key = 'sync.state'`;
      expect(await runSync(pc, opts)).toMatchObject({ ok: true, pulled: 8, conflicts: 0 }); // and the two charges again, twice, and the shop
      expect(await assetOnPc()).toEqual(there);
      expect((await runSync(pc, opts)).pulled).toBe(0);

      // 3f. repair prices: a PC on a version before 0110 had no tables for them. Once updated it takes the whole list, page
      // by page, and only once; the ready-made list added on both sides stays one
      const rp = await import("../src/lib/services/repair-prices");
      const { PERMISSIONS } = await import("../src/lib/auth/permissions");
      const as = (x: typeof web, bid: number, user: number) => ({ db: drizzle(x, { schema: s, casing: "snake_case" }), session: { user: { id: user }, business: { id: bid, settings: {}, enabledModules: { repair: true } }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set(), locationIds: [] } as never });
      const W = as(web, biz!.id, owner!.id), P = as(pc, Number(pv!.bid), Number(pu!.id));
      const list = { brands: ["Apple", "Samsung", "Xiaomi", "vivo", "OPPO"] };
      await W.db.transaction((tx) => rp.addDeviceList(tx as never, W.session, list));
      const [wm] = await web<{ id: string; uid: string }[]>`select id::text, uid::text from repair_models where name = 'iPhone 13'`;
      const [wt] = await web<{ id: string }[]>`select id::text from repair_charge_types where name = 'Labour'`;
      await W.db.transaction((tx) => rp.saveRepairPrices(tx as never, W.session, rp.saveRepairPricesSchema.parse({ change: [{ id: wm!.id, prices: { [`${wt!.id}:0`]: "500" } }] })));
      const count = async (x: typeof web) => (await x<{ b: number; m: number; t: number; c: number }[]>`select (select count(*)::int from repair_brands) as b, (select count(*)::int from repair_models) as m, (select count(*)::int from repair_charge_types) as t, (select count(*)::int from repair_model_charges) as c`)[0]!;
      const all = await count(web);
      expect(all).toMatchObject({ b: 5, t: 2, c: 1 }); expect(all.m).toBeGreaterThan(1000);
      await until(async () => { r = await runSync(pc, opts); return count(pc); }, (x) => x.c === 1 && x.m === all.m || !r.ok);
      expect(await count(pc)).toEqual(all);
      await pc.begin(async (tx) => { await tx`select set_config('app.sync_origin', 'W', true)`; for (const t of ["repair_model_charges", "repair_models", "repair_brands", "repair_charge_types"]) await tx.unsafe(`delete from ${t}`); });
      await pc`update sync_meta set value = jsonb_set(value::jsonb, '{refreshed}', '3')::text where key = 'sync.state'`;
      // (a long log of its own keeps the first run busy: the list then comes with the next one)
      await until(async () => { r = await runSync(pc, opts); return count(pc); }, (x) => x.m === all.m || !r.ok);
      expect(r).toMatchObject({ ok: true, pushed: 0, conflicts: 0 });
      expect(await count(pc)).toEqual(all);
      expect((await pc`select c.amount::float as a from repair_model_charges c join repair_models m on m.id = c.model_id where m.uid = ${wm!.uid}`)[0]!.a).toBe(500);
      expect((await runSync(pc, opts)).pulled).toBe(0);
      // 3g. issues (0111): a PC on a version before it dropped the items and the default charges; once updated it gets them
      await W.db.transaction((tx) => rp.saveIssue(tx as never, W.session, rp.saveIssueSchema.parse({ id: Number(wt!.id), name: "Labour", onNewJobs: true, usedFor: ["phone"], defaults: { 0: "300" } })));
      const issue = async () => (await pc<{ u: string[] | null; a: number | null }[]>`select t.used_for as u, (select d.amount::float from repair_charge_defaults d where d.charge_type_id = t.id) as a from repair_charge_types t where t.name = 'Labour'`)[0];
      await until(async () => { r = await runSync(pc, opts); return issue(); }, (x) => x?.a === 300 || !r.ok);
      expect(await issue()).toEqual({ u: ["phone"], a: 300 });
      await pc.begin(async (tx) => { await tx`select set_config('app.sync_origin', 'W', true)`; await tx`delete from repair_charge_defaults`; await tx`update repair_charge_types set used_for = null`; });
      await pc`update sync_meta set value = jsonb_set(value::jsonb, '{refreshed}', '4')::text where key = 'sync.state'`;
      await until(async () => { r = await runSync(pc, opts); return issue(); }, (x) => x?.a === 300 || !r.ok);
      expect(r).toMatchObject({ ok: true, pushed: 0, conflicts: 0 });
      expect(await issue()).toEqual({ u: ["phone"], a: 300 });
      expect((await runSync(pc, opts)).pulled).toBe(0);
      // the PC presses "Add phone list" too: nothing new
      expect((await P.db.transaction((tx) => rp.addDeviceList(tx as never, P.session, list))).added).toBe(0);

      // 3h. print layouts (0112): a PC on a version before had no tables for them; once updated it gets them, once
      const rl = await import("../src/lib/services/repair-layouts");
      await W.db.transaction(async (tx) => {
        const { id } = await rl.createRepairLayout(tx as never, W.session, { kind: "sticker", name: "Bag", starter: "sticker-qr" });
        await rl.saveLayoutChoice(tx as never, W.session, { kind: "sticker", locationId: null, choice: id });
      });
      const layouts = async (x: typeof web) => (await x<{ n: string; v: number; kind: string }[]>`select l.name as n, (select count(*)::int from repair_layout_versions v where v.layout_id = l.id) as v, c.kind from repair_layouts l join repair_layout_choices c on c.layout_id = l.id`)[0];
      const bag = { n: "Bag", v: 1, kind: "sticker" };
      expect(await layouts(web)).toEqual(bag);
      await until(async () => { r = await runSync(pc, opts); return layouts(pc); }, (x) => !!x || !r.ok);
      expect(await layouts(pc)).toEqual(bag);
      await pc.begin(async (tx) => { await tx`select set_config('app.sync_origin', 'W', true)`; for (const t of ["repair_layout_choices", "repair_layout_versions", "repair_layouts"]) await tx.unsafe(`delete from ${t}`); });
      await pc`update sync_meta set value = jsonb_set(value::jsonb, '{refreshed}', '5')::text where key = 'sync.state'`;
      await until(async () => { r = await runSync(pc, opts); return layouts(pc); }, (x) => !!x || !r.ok);
      expect(r).toMatchObject({ ok: true, pushed: 0, conflicts: 0 });
      expect(await layouts(pc)).toEqual(bag);
      expect((await runSync(pc, opts)).pulled).toBe(0);
      // the same choice made on both while apart: the later one, on both, as each node's own layout
      const [wLoc] = await web<{ id: string; uid: string }[]>`select id::text, uid::text from locations where name = 'Counter' and business_id = ${biz!.id}`;
      const [pLoc] = await pc<{ id: string }[]>`select id::text from locations where uid = ${wLoc!.uid}`;
      const [pLay] = await pc<{ id: string }[]>`select id::text from repair_layouts`;
      await W.db.transaction((tx) => rl.saveLayoutChoice(tx as never, W.session, { kind: "sticker", locationId: Number(wLoc!.id), choice: "standard" }));
      await P.db.transaction((tx) => rl.saveLayoutChoice(tx as never, P.session, { kind: "sticker", locationId: Number(pLoc!.id), choice: Number(pLay!.id) }));
      const atCounter = async (x: typeof web) => (await x<{ n: string | null }[]>`select l.name as n from repair_layout_choices c left join repair_layouts l on l.id = c.layout_id where c.location_id is not null`).map((q) => q.n);
      expect([await atCounter(web), await atCounter(pc)]).toEqual([[null], ["Bag"]]);
      await until(async () => { r = await runSync(pc, opts); return atCounter(web); }, (x) => x[0] === "Bag" || !r.ok);
      await runSync(pc, opts);
      expect([await atCounter(web), await atCounter(pc)]).toEqual([["Bag"], ["Bag"]]);

      // 3i. a shop turned off in Super admin (0113): the PC gets it, and can't turn it on again by editing the shop
      const shopOff = async (x: typeof web) => (await x<{ off: boolean; mobile: string | null }[]>`select switched_off as off, mobile from locations where uid = ${wLoc!.uid}`)[0];
      await web`update locations set switched_off = true, updated_at = now() where id = ${wLoc!.id}`;
      await until(async () => { r = await runSync(pc, opts); return shopOff(pc); }, (x) => !!x?.off || !r.ok);
      expect(await shopOff(pc)).toMatchObject({ off: true });
      const { nextNumber } = await import("../src/lib/services/numbering");
      const [pcBiz] = await pc<{ id: string }[]>`select id::text from businesses`;
      await expect(P.db.transaction((tx) => nextNumber(tx as never, { businessId: Number(pcBiz!.id), locationId: Number(pLoc!.id), docType: "sale" }))).rejects.toThrow("turned off");
      await pc`update locations set switched_off = false, mobile = '9800000001', updated_at = now() where id = ${pLoc!.id}`;
      await until(async () => { r = await runSync(pc, opts); return shopOff(web); }, (x) => x?.mobile === "9800000001" || !r.ok);
      expect(await shopOff(web)).toEqual({ off: true, mobile: "9800000001" });
      // a PC on a version before 0113 dropped the column: once updated it takes the shops again
      await pc`update sync_meta set value = jsonb_set(value::jsonb, '{refreshed}', '6')::text where key = 'sync.state'`;
      await until(async () => { r = await runSync(pc, opts); return shopOff(pc); }, (x) => !!x?.off || !r.ok);
      expect(await shopOff(pc)).toEqual({ off: true, mobile: "9800000001" });

      // 3j. another company's job number on a repair job (0116): a PC on a version before it dropped the column
      const [anyone] = await web<{ id: string }[]>`select id::text from contacts where business_id = ${biz!.id} order by id limit 1`;
      const [wJob] = await web<{ uid: string }[]>`insert into repair_jobs (business_id, location_id, job_no, contact_id, public_token, ref_no, created_by) values (${biz!.id}, ${wLoc!.id}, 'JOB-REF-1', ${anyone!.id}, 'tok-ref-1', '4178823901', ${owner!.id}) returning uid::text`;
      const refNo = async () => (await pc<{ r: string | null }[]>`select ref_no as r from repair_jobs where uid = ${wJob!.uid}`)[0];
      await until(async () => { r = await runSync(pc, opts); return refNo(); }, (x) => !!x || !r.ok);
      expect(await refNo()).toEqual({ r: "4178823901" });
      await pc.begin(async (tx) => { await tx`select set_config('session_replication_role', 'replica', true)`; await tx`update repair_jobs set ref_no = null where uid = ${wJob!.uid}`; });
      await pc`update sync_meta set value = jsonb_set(value::jsonb, '{refreshed}', '8')::text where key = 'sync.state'`;
      await until(async () => { r = await runSync(pc, opts); return refNo(); }, (x) => !!x?.r || !r.ok);
      expect(await refNo()).toEqual({ r: "4178823901" });

      // 3l. warranty claims (0121): a PC on a version before had no table for them; once updated it gets them
      await web`insert into repair_warranty_claims (business_id, job_id, claimed_on, problem, created_by) select business_id, id, current_date, 'Dead again', created_by from repair_jobs where uid = ${wJob!.uid}`;
      const claim = async () => (await pc<{ p: string; j: string }[]>`select c.problem as p, j.uid::text as j from repair_warranty_claims c join repair_jobs j on j.id = c.job_id`)[0];
      await until(async () => { r = await runSync(pc, opts); return claim(); }, (x) => !!x || !r.ok);
      expect(await claim()).toEqual({ p: "Dead again", j: wJob!.uid });
      await pc.begin(async (tx) => { await tx`select set_config('session_replication_role', 'replica', true)`; await tx`delete from repair_warranty_claims`; });
      await pc`update sync_meta set value = jsonb_set(value::jsonb, '{refreshed}', '12')::text where key = 'sync.state'`;
      await until(async () => { r = await runSync(pc, opts); return claim(); }, (x) => !!x || !r.ok);
      expect(await claim()).toEqual({ p: "Dead again", j: wJob!.uid });
      // 3k. the QR menu (0118): a PC on a version before had no tables for it and no code column; once updated it gets them, once
      const [wProd] = await web<{ id: string }[]>`select id::text from products where business_id = ${biz!.id} order by id limit 1`;
      await web`insert into qr_menu_items (business_id, product_id, title) values (${biz!.id}, ${wProd!.id}, 'On the menu')`;
      await web`insert into tables_ (business_id, location_id, name, qr_token) values (${biz!.id}, ${wLoc!.id}, 'QR 1', 'qr-sync-1')`;
      const qr = async () => (await pc<{ t: string; q: string | null }[]>`select (select title from qr_menu_items limit 1) as t, (select qr_token from tables_ where name = 'QR 1') as q`)[0]!;
      const menu = { t: "On the menu", q: "qr-sync-1" };
      await until(async () => { r = await runSync(pc, opts); return qr(); }, (x) => (!!x.t && !!x.q) || !r.ok);
      expect(await qr()).toEqual(menu);
      await pc.begin(async (tx) => { await tx`select set_config('app.sync_origin', 'W', true)`; await tx`select set_config('session_replication_role', 'replica', true)`; await tx`delete from qr_menu_items`; await tx`update tables_ set qr_token = null`; });
      await pc`update sync_meta set value = jsonb_set(value::jsonb, '{refreshed}', '10')::text where key = 'sync.state'`;
      await until(async () => { r = await runSync(pc, opts); return qr(); }, (x) => (!!x.t && !!x.q) || !r.ok);
      expect(r).toMatchObject({ ok: true, pushed: 0, conflicts: 0 });
      expect(await qr()).toEqual(menu);

      // 4. a PC that already has its own business is not mixed in
      await pc2`insert into businesses (name) values ('Offline Shop')`;
      const b2 = await lic.activateWithKey(key, { machineHash: "b".repeat(64), name: "Till 2", platform: "win32", appVersion: "0.1.0" });
      expect((await runSync(pc2, { ...opts, token: b2.token })).error).toMatch(/already has its own data/);

      // 5. a blocked PC can't sync
      const [dev] = await db.select().from(s.devices).where(eq(s.devices.nodeCode, "S1"));
      await lic.revokeDevice(biz!.id, dev!.id, owner!.id);
      expect((await runSync(pc, opts)).error).toMatch(/blocked/);
    } finally {
      vi.unstubAllGlobals();
      await web.end(); await pc.end(); await pc2.end();
      await new Promise((r) => setTimeout(r, 300));
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 180_000);
});
