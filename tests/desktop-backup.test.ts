import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import postgres from "postgres";
import { bootSchema, backup, restore } from "../scripts/desktop-boot";
import { collect } from "../src/lib/sync/engine";

/**
 * Desktop backup / restore round trip (scripts/desktop-boot.ts) on a throwaway database of its own — restore replaces
 * every table, so it never runs on the shared test database.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;

run("desktop backup and restore", () => {
  it("restores exactly what was backed up, and new rows continue after the restored ids", async () => {
    const name = `bo_backup_${Date.now()}`;
    const admin = postgres(url!, { prepare: false, max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    const u = new URL(url!); u.pathname = `/${name}`; const dbUrl = u.toString();
    const dir = mkdtempSync(path.join(os.tmpdir(), "bo-backup-"));
    const file = path.join(dir, "b.dump.gz");
    try {
      await bootSchema(dbUrl);
      const sql = postgres(dbUrl, { prepare: false, max: 1, onnotice: () => {} });
      const [b] = await sql`insert into businesses (name, settings) values ('T-Backup', '{"setup":"offline_hub"}'::jsonb) returning id`;
      const [l] = await sql`insert into locations (business_id, name) values (${b!.id}, 'Shop') returning id`;
      await sql`insert into contacts (business_id, kind, display_name, mobile, notes) values (${b!.id}, 'customer', 'Tab\tand ''quote'' \\ back', '9000000001', ${"line1\nline2"})`;
      const [u1] = await sql`insert into users (auth_user_id, business_id, username, first_name, default_location_id) values (gen_random_uuid(), ${b!.id}, 'owner', 'Ówner', ${l!.id}) returning id`;
      const counts = async () => (await sql`select (select count(*) from businesses)::int b, (select count(*) from contacts)::int c, (select count(*) from users)::int u, (select count(*) from permissions)::int p`)[0];
      const before = await counts();
      await backup(dbUrl, file);
      // change everything after the backup, then restore
      await sql`delete from users`; await sql`update contacts set display_name = 'changed'`; await sql`insert into businesses (name) values ('after')`;
      await sql.end();
      await restore(dbUrl, file);
      const sql2 = postgres(dbUrl, { prepare: false, max: 1, onnotice: () => {} });
      expect((await sql2`select (select count(*) from businesses)::int b, (select count(*) from contacts)::int c, (select count(*) from users)::int u, (select count(*) from permissions)::int p`)[0]).toEqual(before);
      const [c] = await sql2`select display_name, notes from contacts`;
      expect(c).toEqual({ display_name: "Tab\tand 'quote' \\ back", notes: "line1\nline2" });
      expect((await sql2`select first_name from users where id = ${u1!.id}`)[0]?.first_name).toBe("Ówner");
      const [nb] = await sql2`insert into businesses (name) values ('next') returning id`;
      expect(Number(nb!.id)).toBeGreaterThan(Number(b!.id));
      // a backup from an older version: a column added since takes its default, one dropped since is skipped
      await sql2`alter table contacts add column zz_old text default 'gone'`;
      await sql2`update contacts set zz_old = 'was here'`;
      await sql2.end();
      const file2 = path.join(dir, "older.dump.gz");
      await backup(dbUrl, file2);
      const sql3 = postgres(dbUrl, { prepare: false, max: 1, onnotice: () => {} });
      await sql3`alter table contacts drop column zz_old`;
      await sql3`alter table contacts add column zz_new text not null default 'fresh'`;
      await sql3.end();
      await restore(dbUrl, file2);
      const sql4 = postgres(dbUrl, { prepare: false, max: 1, onnotice: () => {} });
      expect((await sql4`select display_name, zz_new from contacts`)[0]).toEqual({ display_name: "Tab\tand 'quote' \\ back", zz_new: "fresh" });
      expect((await sql4`select count(*)::int n from users`)[0]?.n).toBe(before!.u);
      // the backup of another PC (its PostgreSQL had counted much further): sent changes stay sent, unsent ones and
      // everything made here afterwards still go up to the website
      const [edge] = await sql4`select seq::text as s from sync_changes order by seq desc limit 1`;
      await sql4`update contacts set display_name = 'not sent yet'`;
      await sql4`update sync_changes set xid = (xid::text::bigint + 9000000000)::text::xid8`;
      const [top] = await sql4`select xid::text as x from sync_changes where seq = ${edge!.s}::bigint`;
      await sql4`insert into sync_meta (key, value) values ('sync.state', ${JSON.stringify({ pull: { x: "7", s: "7" }, push: { x: top!.x, s: edge!.s } })}) on conflict (key) do update set value = excluded.value`;
      await sql4.end();
      const file3 = path.join(dir, "other-pc.dump.gz");
      await backup(dbUrl, file3); await restore(dbUrl, file3);
      const sql5 = postgres(dbUrl, { prepare: false, max: 1, onnotice: () => {} });
      await sql5`update users set first_name = 'After' where id = ${u1!.id}`;
      const st = JSON.parse((await sql5`select value as v from sync_meta where key = 'sync.state'`)[0]!.v as string) as { pull: unknown; push: { x: string; s: string } };
      expect(st.pull).toEqual({ x: "7", s: "7" });
      // (a change is read once every older transaction on the server has ended: other tests run beside this one)
      await vi.waitFor(async () => expect((await collect(sql5, Number(b!.id), st.push, (o) => o === null)).changes.map((c) => c.t).sort()).toEqual(["contacts", "users"]), { timeout: 60_000, interval: 200 });
      await sql5.end();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await admin.unsafe(`drop database if exists ${name} with (force)`);
      await admin.end();
    }
  }, 120_000);
});
