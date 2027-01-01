import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";

/**
 * The sync engine (docs/18 §B3b) between two real databases — "the website" (node W) and "a PC" (node S1):
 * the PC's first copy (in small pages, parents first), a bill's money made on the PC reaching the website with its
 * ledger key pointing at the website's own contact id, a change made on the website coming back (and the PC's own
 * changes not echoed), a child row that arrives before its parent, and a row aimed at another business refused.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
// a change shows once every transaction older than it has finished — on the whole server, so another test's open
// transaction can hold it back for a moment (production: the next run picks it up)
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  for (let n = 0; ; n++) { const v = await fn(); if (ok(v) || n > 100) return v; await new Promise((r) => setTimeout(r, 100)); }
}
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("sync engine", () => {
  it("copies a business to a PC and syncs both ways inside it", async () => {
    const stamp = Date.now();
    const names = { web: `bo_sweb_${stamp}`, pc: `bo_spc_${stamp}` };
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    for (const n of Object.values(names)) await admin.unsafe(`create database ${n}`);
    process.env.DATABASE_URL = dbUrl(names.web);
    process.env.DATABASE_DIRECT_URL = dbUrl(names.web);
    const web = postgres(dbUrl(names.web), { max: 2, onnotice: () => {} });
    const pc = postgres(dbUrl(names.pc), { max: 2, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { setNode } = await import("../src/lib/sync/node");
      const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
      const { getControlDb } = await import("../src/lib/db/client");
      const { apply, collect, snapshot, logPosition, SNAP_START, START } = await import("../src/lib/sync/engine");
      const s = await import("../src/lib/db/schema");

      await migrateDatabase(web);
      await migrateDatabase(pc);
      await pc`update sync_meta set value = 'L' where key = 'node'`;
      await setNode(pc, "S1");
      const db = await getControlDb();
      await seedPermissionRegistry(db as never);
      const { drizzle } = await import("drizzle-orm/postgres-js");
      await seedPermissionRegistry(drizzle(pc, { schema: s, casing: "snake_case" }) as never); // the desktop boot does this
      // a Saudi business: its country must reach the PC (countries stays local, same ids everywhere)
      const [sa] = await web<{ id: number }[]>`select id::int as id from countries where code = 'SA'`;
      const [biz] = await db.insert(s.businesses).values({ name: "Synced Shop", countryId: sa!.id, currencyCode: "SAR", timeZone: "Asia/Riyadh" }).returning();
      const [other] = await db.insert(s.businesses).values({ name: "Someone Else" }).returning();
      for (const b of [biz!, other!]) {
        await provisionBusiness(db as never, b.id);
        await db.insert(s.locations).values({ businessId: b.id, name: `${b.name} counter` });
        await db.insert(s.contacts).values({ businessId: b.id, kind: "customer", displayName: `Ravi of ${b.name}`, mobile: `98${b.id}000000`.slice(0, 10) });
      }
      await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: biz!.id, username: "owner", firstName: "O" });
      const count = (sql: postgres.Sql, t: string, where = "true") => sql.unsafe<{ n: number }[]>(`select count(*)::int as n from ${t} where ${where}`).then((r) => r[0]!.n);

      // 1. the PC's first copy, 40 rows a page; then the website's changes from where the copy started
      const from = await logPosition(web);
      let pcBid: number | null = null;
      for (let pos: typeof SNAP_START | null = SNAP_START; pos; ) {
        const page = await snapshot(web, biz!.id, pos, 40);
        pcBid = (await apply(pc, "W", page.changes, pcBid)).businessId;
        pos = page.next;
      }
      expect(pcBid).toBeGreaterThan(0);
      // a PC's own password hash never travels
      expect((await snapshot(web, biz!.id, SNAP_START, 5000)).changes.filter((c) => c.t === "users").every((c) => !("password_hash" in c.r!))).toBe(true);
      expect(await count(pc, "sync_inbox")).toBe(0);
      expect(await pc`select tbl, error from sync_conflicts`).toEqual([]);
      expect(await count(pc, "businesses")).toBe(1); // only this business
      expect(await pc`select country_id::int as c, currency_code as cur, time_zone as tz from businesses`).toEqual([{ c: sa!.id, cur: "SAR", tz: "Asia/Riyadh" }]);
      for (const t of ["contacts", "payment_methods", "roles", "role_permissions", "locations", "users", "units"]) {
        const scope = t === "role_permissions" ? `role_id in (select id from roles where business_id = ${biz!.id})` : `business_id = ${biz!.id}`;
        expect({ t, n: await count(pc, t) }).toEqual({ t, n: await count(web, t, scope) });
      }
      // the copied rows keep their uid and owner
      const [wc] = await web<{ uid: string; id: string }[]>`select uid::text, id::text from contacts where business_id = ${biz!.id} and display_name like 'Ravi%'`;
      const [pcContact] = await pc<{ id: string; origin_node: string | null; bid: string }[]>`select id::text, origin_node, business_id::text as bid from contacts where uid = ${wc!.uid}`;
      expect(pcContact).toMatchObject({ origin_node: "W", bid: String(pcBid) });

      // 2. on the PC: money received from that customer (ledger key = the PC's contact id)
      const [pm] = await pc<{ id: string }[]>`select id::text from payment_methods where business_id = ${pcBid} order by id limit 1`;
      const [user] = await pc<{ id: string }[]>`select id::text from users limit 1`;
      const [pay] = await pc<{ uid: string }[]>`insert into payments (business_id, direction, payment_method_id, amount, paid_at, created_by, ledger_key, contact_id)
        values (${pcBid}, 'in', ${pm!.id}, '1234.5678', now(), ${user!.id}, ${`contact:${pcContact!.id}:c`}, ${pcContact!.id}) returning uid::text`;
      const pcOut = await until(() => collect(pc, pcBid!, START, (o) => o === null, 10_000), (x) => x.changes.length > 0);
      expect(pcOut.changes.map((c) => c.t)).toEqual(["payments"]); // the copy received from W is not sent back
      expect(pcOut.changes[0]!.r!.ledger_key).toBe(`contact:@${wc!.uid}:c`);
      const r1 = await apply(web, "S1", pcOut.changes, biz!.id);
      expect(await web`select error from sync_conflicts`).toEqual([]);
      expect(r1).toMatchObject({ applied: 1, waiting: 0, conflicts: 0 });
      const [wp] = await web<{ amount: string; ledger_key: string; origin_node: string; contact_id: string }[]>`select amount::text, ledger_key, origin_node, contact_id::text from payments where uid = ${pay!.uid}`;
      expect(wp).toEqual({ amount: "1234.5678", ledger_key: `contact:${wc!.id}:c`, origin_node: "S1", contact_id: wc!.id });

      // 3. on the website: the customer renamed; the PC's next pull gets that, not its own payment back
      await web`update contacts set display_name = 'Ravi Kumar' where uid = ${wc!.uid}`;
      const back = await until(() => collect(web, biz!.id, from, (o) => o !== "S1", 10_000), (x) => x.changes.some((c) => c.t === "contacts"));
      // (the position may start a little early when other transactions were running — repeats are harmless)
      expect(back.changes.some((c) => c.t === "contacts" && c.u === wc!.uid)).toBe(true);
      expect(back.changes.find((c) => c.t === "payments")).toBeUndefined(); // its own payment isn't echoed
      await apply(pc, "W", back.changes, pcBid);
      expect((await pc`select display_name from contacts where uid = ${wc!.uid}`)[0]!.display_name).toBe("Ravi Kumar");
      // and later pages never carry its own rows either
      expect((await collect(web, biz!.id, back.next, (o) => o !== "S1")).changes.find((c) => c.t === "payments")).toBeUndefined();

      // 4. a child before its parent: an allocation-free journal line arrives first, waits, then lands with its journal
      await pc`insert into journals (business_id, doc_no, journal_date, total, created_by) values (${pcBid}, 'JV-S1-1', now(), '10', ${user!.id})`;
      const [jid] = await pc<{ id: string }[]>`select id::text from journals where doc_no = 'JV-S1-1'`;
      await pc`insert into journal_lines (journal_id, line_no, dr_key, cr_key, amount) values (${jid!.id}, 1, ${`contact:${pcContact!.id}`}, 'sys:round_off', '10')`;
      const jOut = await until(() => collect(pc, pcBid!, pcOut.next, (o) => o === null, 10_000), (x) => x.changes.some((c) => c.t === "journal_lines"));
      const lineFirst = jOut.changes.filter((c) => c.t === "journal_lines");
      expect(await apply(web, "S1", lineFirst, biz!.id)).toMatchObject({ applied: 0, waiting: 1 });
      expect(await apply(web, "S1", jOut.changes.filter((c) => c.t === "journals"), biz!.id)).toMatchObject({ applied: 2, waiting: 0 });
      expect((await web`select l.dr_key from journal_lines l join journals j on j.id = l.journal_id where j.doc_no = 'JV-S1-1'`)[0]!.dr_key).toBe(`contact:${wc!.id}`);

      // 4b. a bill belongs to the node that made it: the PC can't change the website's bill, but money may land on it
      const [doc] = await web<{ uid: string }[]>`insert into documents (public_id, business_id, type, status, doc_date, created_by, grand_total)
        values (${`t-${stamp}`}, ${biz!.id}, 'sale', 'final', now(), (select id from users where business_id = ${biz!.id} limit 1), '100') returning uid::text`;
      await apply(pc, "W", (await until(() => collect(web, biz!.id, back.next, (o) => o !== "S1", 10_000), (x) => x.changes.some((c) => c.t === "documents"))).changes, pcBid);
      await expect(pc`update documents set status = 'cancelled' where uid = ${doc!.uid}`).rejects.toThrow(/SYNC_OWNER:W/);
      await pc`update documents set paid_total = '100', payment_status = 'paid' where uid = ${doc!.uid}`;
      const { syncOwnerOf, syncOwnerMessage } = await import("../src/lib/errors");
      const err = await pc`update documents set grand_total = '1' where uid = ${doc!.uid}`.catch((e: unknown) => e);
      expect(syncOwnerMessage(syncOwnerOf(err)!)).toMatch(/made on the website/);
      await web`update documents set status = 'cancelled' where uid = ${doc!.uid}`; // its own node may

      // 4c. a grant of a permission the website has and this PC's version doesn't know yet (a module added since):
      // it waits in the inbox instead of being rejected, and lands once the PC knows the key (after its update)
      await web`insert into permissions (key, module, action, label) values ('newmod.view', 'newmod', 'view', 'See new module')`;
      await web`insert into role_permissions (role_id, permission_key) select id, 'newmod.view' from roles where business_id = ${biz!.id} order by id limit 1`;
      const grant = await until(() => collect(web, biz!.id, back.next, (o) => o !== "S1", 10_000), (x) => x.changes.some((c) => c.t === "role_permissions"));
      const rp = grant.changes.filter((c) => c.t === "role_permissions");
      expect(await apply(pc, "W", rp, pcBid)).toMatchObject({ applied: 0, waiting: 1, conflicts: 0 });
      expect(await count(pc, "sync_conflicts")).toBe(0);
      await pc`insert into permissions (key, module, action, label) values ('newmod.view', 'newmod', 'view', 'See new module')`; // the update's boot
      expect(await apply(pc, "W", [], pcBid)).toMatchObject({ applied: 1, waiting: 0 });
      expect(await count(pc, "role_permissions", `permission_key = 'newmod.view'`)).toBe(1);

      // 5. a forged row aimed at the other business is refused: it can't point there, and can't overwrite its rows
      const [otherBiz] = await web<{ uid: string }[]>`select uid::text from businesses where id = ${other!.id}`;
      const [otherContact] = await web<{ uid: string }[]>`select uid::text from contacts where business_id = ${other!.id} limit 1`;
      const forged = { t: "contacts", u: otherContact!.uid, r: { ...pcOut.changes[0]!.r, uid: otherContact!.uid, business_id: otherBiz!.uid, display_name: "hijacked", kind: "customer" } };
      const r5 = await apply(web, "S1", [forged, { t: "contacts", u: crypto.randomUUID(), r: { uid: crypto.randomUUID(), business_id: otherBiz!.uid, kind: "customer", display_name: "planted", mobile: "9111111111" } }], biz!.id);
      expect(r5.applied).toBe(0);
      expect(await count(web, "contacts", `display_name in ('hijacked', 'planted')`)).toBe(0);

      // 6. small pages read the whole log: entry 1000 comes after 999, not before 978, also inside one transaction
      const keys = (changes: Array<{ t: string; u: string }>) => changes.map((c) => `${c.t}:${c.u}`);
      const whole = await collect(pc, pcBid!, START, () => true, 1_000_000);
      expect(whole.more).toBe(false); expect(whole.changes.length).toBeGreaterThan(100);
      const paged = new Set<string>();
      for (let at = START, more = true; more; ) { const p = await collect(pc, pcBid!, at, () => true, 7); keys(p.changes).forEach((k) => paged.add(k)); at = p.next; more = p.more; }
      expect(keys(whole.changes).filter((k) => !paged.has(k))).toEqual([]);
    } finally {
      await web.end(); await pc.end();
      await new Promise((r) => setTimeout(r, 300));
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 180_000);
});
