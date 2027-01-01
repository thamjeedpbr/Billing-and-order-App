import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";

/** A branch's day (Daily money report) started on a shop PC and on the website while apart is one day (sync/clash.ts). */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("money days sync", () => {
  it("the same day started on both sides becomes one, with the counts of the one changed last", { timeout: 120000 }, async () => {
    const stamp = Date.now(), names = { web: `bo_dweb_${stamp}`, pc: `bo_dpc_${stamp}` };
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    for (const n of Object.values(names)) await admin.unsafe(`create database ${n}`);
    const web = postgres(dbUrl(names.web), { max: 2, onnotice: () => {} }), pc = postgres(dbUrl(names.pc), { max: 2, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { setNode } = await import("../src/lib/sync/node");
      const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
      const { apply, snapshot, SNAP_START, wholeTables } = await import("../src/lib/sync/engine");
      const { drizzle } = await import("drizzle-orm/postgres-js");
      const s = await import("../src/lib/db/schema");
      const webDb = drizzle(web, { schema: s, casing: "snake_case" });
      await Promise.all([migrateDatabase(web), migrateDatabase(pc)]);
      await pc`update sync_meta set value = 'L' where key = 'node'`;
      await setNode(pc, "S1");
      await seedPermissionRegistry(webDb as never); await seedPermissionRegistry(drizzle(pc, { schema: s, casing: "snake_case" }) as never);
      const [biz] = await webDb.insert(s.businesses).values({ name: "Two Tills" }).returning();
      await provisionBusiness(webDb as never, biz!.id);
      await webDb.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: biz!.id, username: "owner", firstName: "O" });
      await web`insert into locations (business_id, name) values (${biz!.id}, 'T-Day')`;
      let pcBid: number | null = null;
      for (let pos: typeof SNAP_START | null = SNAP_START; pos; ) { const page = await snapshot(web, biz!.id, pos, 1000); pcBid = (await apply(pc, "W", page.changes, pcBid)).businessId; pos = page.next; }

      const start = (sql: typeof pc, bid: number, cash: number, ago: string) => sql`insert into money_days (business_id, location_id, day, opened_at, opened_by, opening_counted, created_at)
        select ${bid}, l.id, '2026-12-31', now(), u.id, ${cash}, now() - ${ago}::interval from locations l, users u where l.name = 'T-Day' and u.username = 'owner'`;
      await start(web, biz!.id, 500, "2 hours"); await start(pc, pcBid!, 480, "1 hour");
      await pc`update money_days set status = 'closed', closed_at = now(), closed_by = opened_by, checks = '[{"name":"Cash","kind":"cash","cash":true,"expected":"480.00","counted":"470.00"}]'::jsonb, note = 'Short', updated_at = now()`;
      const fromPc = await wholeTables(pc, pcBid!, ["money_days"]), fromWeb = await wholeTables(web, biz!.id, ["money_days"]);
      expect([fromPc.length, fromWeb.length]).toEqual([1, 1]);
      await apply(web, "S1", fromPc, biz!.id); await apply(pc, "W", fromWeb, pcBid);
      const days = (sql: typeof pc) => sql`select status, opening_counted::float as cash, note, checks->0->>'counted' as counted from money_days`.then((r) => r.map((x) => ({ ...x })));
      const want = [{ status: "closed", cash: 480, note: "Short", counted: "470.00" }];
      expect(await days(web)).toEqual(want); expect(await days(pc)).toEqual(want);
    } finally {
      await web.end(); await pc.end();
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`);
      await admin.end();
    }
  });
});
