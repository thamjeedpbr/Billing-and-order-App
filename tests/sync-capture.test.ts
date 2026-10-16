import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";

/**
 * Sync groundwork (docs/18 §B3a, drizzle/custom/0004_sync.sql): every synced row has a uid and its node; the database
 * logs each insert / update / delete by itself — whoever writes — and marks changes received from another node;
 * every table is either synced or listed as local. Runs on a database of its own.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("sync change capture", () => {
  it("gives rows a uid and node, logs changes, and covers every table", async () => {
    const name = `bo_sync_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    const sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { LOCAL_TABLES, nodeOf, setNode } = await import("../src/lib/sync/node");
      await migrateDatabase(sql);
      await migrateDatabase(sql); // again: idempotent
      expect(await nodeOf(sql)).toBe("W");

      // every base table: synced (has the trigger + uid) or local — nothing in between
      const tables = (await sql<{ t: string }[]>`select table_name as t from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`).map((r) => r.t);
      const synced = new Set((await sql<{ t: string }[]>`select c.relname as t from pg_trigger g join pg_class c on c.oid = g.tgrelid where g.tgname = 'sync_capture'`).map((r) => r.t));
      const withUid = new Set((await sql<{ t: string }[]>`select table_name as t from information_schema.columns where table_schema = 'public' and column_name = 'origin_node'`).map((r) => r.t));
      for (const t of tables) {
        const local = (LOCAL_TABLES as readonly string[]).includes(t);
        expect({ t, synced: synced.has(t), uid: withUid.has(t) }).toEqual({ t, synced: !local, uid: !local });
      }
      expect(synced.has("documents") && synced.has("payments") && synced.has("stock_movements")).toBe(true);
      expect(synced.has("stock_levels") || synced.has("jobs")).toBe(false);

      const [b] = await sql<{ id: number }[]>`insert into businesses (name) values ('Sync Shop') returning id`;
      const [c] = await sql<{ id: number; uid: string; origin_node: string }[]>`insert into contacts (business_id, kind, display_name, mobile) values (${b!.id}, 'customer', 'Asha', '9000000001') returning id, uid, origin_node`;
      expect(c!.uid).toMatch(/^[0-9a-f-]{36}$/);
      expect(c!.origin_node).toBe("W");
      const log = () => sql<{ tbl: string; uid: string; op: string; origin: string | null }[]>`select tbl, uid::text, op, origin from sync_changes where tbl = 'contacts' order by seq`;
      expect(await log()).toEqual([{ tbl: "contacts", uid: c!.uid, op: "i", origin: null }]);

      await sql`update contacts set display_name = 'Asha K' where id = ${c!.id}`;
      await sql`update contacts set display_name = 'Asha K' where id = ${c!.id}`; // nothing changed: not logged
      // a change received from PC S1 is marked with its origin, so it isn't sent back there
      await sql.begin(async (tx) => {
        await tx`select set_config('app.sync_origin', 'S1', true)`;
        await tx`update contacts set mobile = '9000000002' where id = ${c!.id}`;
      });
      await sql`delete from contacts where id = ${c!.id}`;
      expect((await log()).map((r) => [r.op, r.origin])).toEqual([["i", null], ["u", null], ["u", "S1"], ["d", null]]);

      // a PC before activation is "L"; on activation its rows take the licence series, without logging a change
      await sql`update sync_meta set value = 'L' where key = 'node'`;
      const [d] = await sql<{ id: number }[]>`insert into contacts (business_id, kind, display_name, mobile) values (${b!.id}, 'customer', 'Offline', '9000000003') returning id`;
      const before = (await log()).length;
      await setNode(sql, "S1");
      expect(await nodeOf(sql)).toBe("S1");
      expect((await sql<{ o: string }[]>`select origin_node as o from contacts where id = ${d!.id}`)[0]!.o).toBe("S1");
      expect((await log()).length).toBe(before);
      await setNode(sql, "S2"); // a restored backup from a replaced PC: new code, the old rows keep theirs
      expect((await sql<{ o: string }[]>`select origin_node as o from contacts where id = ${d!.id}`)[0]!.o).toBe("S1");
      await expect(setNode(sql, "bad code")).rejects.toThrow(/bad node code/);
    } finally {
      await sql.end();
      await admin.unsafe(`drop database if exists ${name} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 120_000);
});
