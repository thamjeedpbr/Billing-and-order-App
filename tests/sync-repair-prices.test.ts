import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";

vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));

/**
 * Repair prices on the website and a shop PC at the same time, while the PC is offline: the ready-made list, a model
 * typed by hand and a price set on both sides end as one row each, with the same price on both.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("repair prices sync", () => {
  it("the same things made on both sides become one", async () => {
    const stamp = Date.now(), names = { web: `bo_rpw_${stamp}`, pc: `bo_rpp_${stamp}` };
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    for (const n of Object.values(names)) await admin.unsafe(`create database ${n}`);
    process.env.DATABASE_URL = dbUrl(names.web); process.env.DATABASE_DIRECT_URL = dbUrl(names.web);
    const web = postgres(dbUrl(names.web), { max: 2, onnotice: () => {} }), pc = postgres(dbUrl(names.pc), { max: 2, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { setNode } = await import("../src/lib/sync/node");
      const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
      const { apply, collect, snapshot, logPosition, SNAP_START } = await import("../src/lib/sync/engine");
      const { PERMISSIONS } = await import("../src/lib/auth/permissions");
      const rp = await import("../src/lib/services/repair-prices");
      const { drizzle } = await import("drizzle-orm/postgres-js");
      const s = await import("../src/lib/db/schema");
      const webDb = drizzle(web, { schema: s, casing: "snake_case" }), pcDb = drizzle(pc, { schema: s, casing: "snake_case" });
      await Promise.all([migrateDatabase(web), migrateDatabase(pc)]);
      await pc`update sync_meta set value = 'L' where key = 'node'`;
      await setNode(pc, "S1");
      await seedPermissionRegistry(webDb as never); await seedPermissionRegistry(pcDb as never);
      const [biz] = await webDb.insert(s.businesses).values({ name: "Phone Shop" }).returning();
      await provisionBusiness(webDb as never, biz!.id);
      await webDb.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: biz!.id, username: "owner", firstName: "O" });
      await webDb.insert(s.priceGroups).values({ businessId: biz!.id, name: "B2B" });

      let bid: number | null = null;
      for (let pos: typeof SNAP_START | null = SNAP_START; pos; ) {
        const page = await snapshot(web, biz!.id, pos, 1000);
        bid = (await apply(pc, "W", page.changes, bid)).businessId;
        pos = page.next;
      }
      const from = { web: await logPosition(web), pc: await logPosition(pc) };
      const session = (id: number, user: number) => ({ user: { id: user }, business: { id, settings: {}, enabledModules: { repair: true } }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set(), locationIds: [] }) as never;
      const side = async (x: typeof web, db: typeof webDb, business: number) => {
        const [u] = await x<{ id: number }[]>`select id::int as id from users limit 1`, S = session(business, u!.id);
        const ids = async () => (await x<{ t: string; g: string }[]>`select (select id from repair_charge_types where name = 'Labour')::text as t, (select id from price_groups where name = 'B2B')::text as g`)[0]!;
        const model = async (n: string) => (await x<{ id: string }[]>`select id::text from repair_models where name = ${n} and deleted_at is null`)[0]!.id;
        const save = async (v: unknown) => db.transaction((tx) => rp.saveRepairPrices(tx as never, S, rp.saveRepairPricesSchema.parse(v)));
        return { ids, model, save, list: (brands: string[]) => db.transaction((tx) => rp.addDeviceList(tx as never, S, { brands })) };
      };
      const W = await side(web, webDb, biz!.id), P = await side(pc, pcDb, bid!);
      const wi = await W.ids(), pi = await P.ids();

      // a brand typed on the website, the same in other letters on the PC; then both add the ready-made list
      await W.save({ add: [{ category: "phone", brand: "Zed", name: "One", prices: { [`${wi.t}:0`]: "100", [`${wi.t}:${wi.g}`]: "80" } }] });
      await P.save({ add: [{ category: "phone", brand: "ZED", name: "ONE", prices: { [`${pi.t}:0`]: "120" } }] });
      await W.list(["Apple"]); await P.list(["Apple", "Nokia"]);
      await W.save({ change: [{ id: await W.model("iPhone 13"), prices: { [`${wi.t}:0`]: "500" } }] });
      await new Promise((r) => setTimeout(r, 20));
      await P.save({ change: [{ id: await P.model("iPhone 13"), prices: { [`${pi.t}:0`]: "550" } }] }); // later: this one stays
      await W.save({ change: [{ id: await W.model("iPhone 6"), name: "iPhone six" }] });

      await W.save({ change: [{ id: await W.model("iPhone 7"), remove: true }] });
      // the website's Labour has another name; a PC that updates late makes "Labour" itself and sends it up first
      const [lab] = await pc<{ r: Record<string, unknown>; uid: string }[]>`select to_jsonb(t) - 'id' - 'business_id' as r, uid::text from repair_charge_types t where name = 'Diagnosis'`;
      await web`update repair_charge_types set name = 'Checking', updated_at = now() where name = 'Diagnosis'`;
      expect(lab!.r.updated_at).toBeNull();
      await apply(web, "S1", [{ t: "repair_charge_types", u: lab!.uid, r: lab!.r }], biz!.id);
      expect((await web`select name from repair_charge_types order by id`).map((r) => r.name)).toEqual(["Labour", "Checking"]);

      // an issue with its items and default charges on the website; the same default set on the PC later
      const one = (db: typeof webDb, business: number, user: number, v: unknown) => db.transaction((tx) => rp.saveIssue(tx as never, session(business, user), rp.saveIssueSchema.parse(v)));
      const uid = async (x: typeof web) => (await x<{ id: number }[]>`select id::int as id from users limit 1`)[0]!.id;
      await one(webDb, biz!.id, await uid(web), { name: "Display change", usedFor: ["phone", "tablet"], defaults: { 0: "1000", [wi.g]: "700" } });
      await new Promise((r) => setTimeout(r, 20));
      await one(pcDb, bid!, await uid(pc), { name: "DISPLAY CHANGE", usedFor: ["phone"], defaults: { 0: "1100" } });

      const swap = async () => {
        const read = async (x: typeof web, b: number, k: "web" | "pc", skip: string) => { let more = true; const out: Awaited<ReturnType<typeof collect>>["changes"] = [];
          for (let n = 0; more && n < 60; n++) { const r = await collect(x, b, from[k], (o) => (k === "pc" ? o === null : o !== skip), 2000); out.push(...r.changes); from[k] = r.next; more = r.more; if (!r.changes.length && !more) break; } return out; };
        // as a PC's run does (sync/client.ts): the website's changes first, then its own
        await apply(pc, "W", await read(web, biz!.id, "web", "S1"), bid!, { seen: from.pc });
        await apply(web, "S1", await read(pc, bid!, "pc", ""), biz!.id);
      };
      for (let n = 0; n < 3; n++) { await new Promise((r) => setTimeout(r, 200)); await swap(); }

      const view = (x: typeof web) => x<{ brand: string; name: string; prices: string | null }[]>`
        select lower(b.name) as brand, lower(m.name) as name, (select string_agg(t.name || ' ' || coalesce(g.name, 'Normal') || ' ' || c.amount::float, ', ' order by g.name nulls first) from repair_model_charges c
            join repair_charge_types t on t.id = c.charge_type_id left join price_groups g on g.id = c.price_group_id where c.model_id = m.id) as prices
          from repair_models m join repair_brands b on b.id = m.brand_id where m.deleted_at is null and b.deleted_at is null order by 1, 2`;
      const a = await view(web), b = await view(pc);
      // the brand and model typed twice are only noted, on whichever side met them; nothing failed, and a price is not worth a note
      for (const x of [web, pc]) for (const c of await x<{ error: string }[]>`select error from sync_conflicts`) expect(c.error).toMatch(/^"(zed|one|display change)" was also made here/i);
      expect([...b]).toEqual([...a]);
      expect(new Set(a.map((r) => `${r.brand}|${r.name}`)).size).toBe(a.length);
      const issues = (x: typeof web) => x<{ n: string; u: string; d: string }[]>`select lower(t.name) as n, array_to_string(t.used_for, ',') as u, string_agg(coalesce(g.name, 'Normal') || ' ' || d.amount::float, ', ' order by g.name nulls first) as d
        from repair_charge_types t join repair_charge_defaults d on d.charge_type_id = t.id left join price_groups g on g.id = d.price_group_id where t.deleted_at is null group by 1, 2`;
      const iw = await issues(web); expect([...(await issues(pc))]).toEqual([...iw]);
      expect(iw).toHaveLength(1); expect(iw[0]).toMatchObject({ n: "display change", u: "phone", d: "Normal 1100, B2B 700" });
      const row = (n: string) => a.filter((r) => r.name === n);
      expect(row("one")).toEqual([{ brand: "zed", name: "one", prices: "Labour Normal 120, Labour B2B 80" }]);
      expect(row("iphone 13")).toEqual([{ brand: "apple", name: "iphone 13", prices: "Labour Normal 550" }]);
      expect(row("iphone six").length).toBe(1); expect(row("iphone 6").length).toBe(0);
      expect(row("iphone 7").length).toBe(0);
      expect(await web`select title from sync_reviews`).toEqual([]); expect(await pc`select title from sync_reviews`).toEqual([]); // nobody is asked anything
      expect(a.some((r) => r.brand === "nokia")).toBe(true);
      // and pressing the button again afterwards adds nothing on either side
      expect((await W.list(["Apple", "Nokia"])).added).toBe(0); expect((await P.list(["Apple", "Nokia"])).added).toBe(0);
    } finally {
      await web.end(); await pc.end();
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`);
      await admin.end();
    }
  }, 120_000);
});
