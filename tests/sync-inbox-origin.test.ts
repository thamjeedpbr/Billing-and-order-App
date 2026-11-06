import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";

/**
 * A row that waited in sync_inbox keeps the node that sent it (docs/18 §7b). The website takes uploads from several
 * PCs; a row from PC S1 that waited (its parent missing, or put back by "Try again" on Conflicts) may be applied while
 * PC S2 is uploading. It must still be logged as S1's — otherwise S2's pull ("everything S2 didn't send") skips it and
 * S2 never gets it — and if it keeps waiting, the inbox must still say S1.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("sync inbox origin", () => {
  it("applies a waiting row under its own sender, not the uploader of the moment", async () => {
    const name = `bo_sinbox_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    const web = postgres(dbUrl(name), { max: 2, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
      const { getControlDb } = await import("../src/lib/db/client");
      const { apply } = await import("../src/lib/sync/engine");
      const s = await import("../src/lib/db/schema");
      await migrateDatabase(web);
      const db = await getControlDb();
      await seedPermissionRegistry(db as never);
      const [biz] = await db.insert(s.businesses).values({ name: "Two PCs" }).returning();
      await provisionBusiness(db as never, biz!.id);
      const [user] = await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: biz!.id, username: "owner", firstName: "O" }).returning();
      const [bizRow] = await web<{ uid: string }[]>`select uid::text from businesses where id = ${biz!.id}`;
      const [userRow] = await web<{ uid: string }[]>`select uid::text from users where id = ${user!.id}`;

      // S1 uploads two journal lines before their journals: both wait, sent by S1
      const j1 = crypto.randomUUID(), j2 = crypto.randomUUID();
      const line = (j: string, no: number) => { const u = crypto.randomUUID(); return { t: "journal_lines", u, r: { uid: u, journal_id: j, line_no: no, dr_key: "sys:cash", cr_key: "sys:round_off", amount: "10" } }; };
      const l1 = line(j1, 1), l2 = line(j2, 1);
      expect(await apply(web, "S1", [l1, l2], biz!.id)).toMatchObject({ applied: 0, waiting: 2 });

      // the first one's journal turns up here by another way (here: made on the website itself)
      await web`insert into journals (uid, business_id, doc_no, journal_date, total, created_by) values (${j1}::uuid, ${biz!.id}, 'JV-1', now(), '10', ${user!.id})`;
      expect(bizRow && userRow).toBeTruthy();

      // S2 uploads something of its own: the waiting S1 line lands now
      const r = await apply(web, "S2", [], biz!.id);
      expect(await web`select error from sync_conflicts`).toEqual([]);
      expect(r).toMatchObject({ applied: 1, waiting: 1 });
      const origins = await web<{ origin: string | null }[]>`select origin from sync_changes where tbl = 'journal_lines' and uid = ${l1.u}::uuid`;
      expect(origins.map((o) => o.origin)).toEqual(["S1"]); // so S2's pull (origin <> S2) brings it to S2
      // the one still waiting is still S1's
      expect(await web`select uid::text, from_node from sync_inbox`).toEqual([{ uid: l2.u, from_node: "S1" }]);
    } finally {
      await web.end();
      await new Promise((r) => setTimeout(r, 300));
      await admin.unsafe(`drop database if exists ${name} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 120_000);
});
