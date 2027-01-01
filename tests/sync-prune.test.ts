import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";

/**
 * Trimming the sync log (lib/sync/prune.ts, docs/18 §B3a): on the website, a change goes once every PC heard from in the
 * last 30 days has read past it and it is a week old; a PC gone longer stops holding it back and is then "behind";
 * with no PC at all, a week is kept. On a PC, what it has uploaded goes; nothing before its first upload. Resolved
 * conflicts older than 90 days go; open ones stay. And the nightly part of Clean up removes only old finished jobs.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("sync log trimming", () => {
  it("trims what every reader has, never what one still needs", async () => {
    const stamp = Date.now();
    const names = { web: `bo_pweb_${stamp}`, pc: `bo_ppc_${stamp}` };
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    for (const n of Object.values(names)) await admin.unsafe(`create database ${n}`);
    process.env.DATABASE_URL = dbUrl(names.web);
    process.env.DATABASE_DIRECT_URL = dbUrl(names.web);
    const web = postgres(dbUrl(names.web), { max: 2, onnotice: () => {} });
    const pc = postgres(dbUrl(names.pc), { max: 2, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { setNode } = await import("../src/lib/sync/node");
      const { pruneSync, prunedUpTo, isBehind } = await import("../src/lib/sync/prune");
      await migrateDatabase(web);
      await migrateDatabase(pc);
      await pc`update sync_meta set value = 'L' where key = 'node'`;
      await setNode(pc, "S1");

      // ten changes, made "40 days ago" … "31 days ago", then two from today
      const add = async (sql: postgres.Sql, daysAgo: number) => {
        const [r] = await sql<{ x: string; s: string }[]>`insert into sync_changes (tbl, uid, op, at) values ('units', gen_random_uuid(), 'i', now() - make_interval(days => ${daysAgo})) returning xid::text as x, seq::text as s`;
        return r!;
      };
      const webRows = [];
      for (let d = 40; d > 30; d--) webRows.push(await add(web, d));
      await add(web, 0); await add(web, 0);
      const total = async (sql: postgres.Sql) => (await sql<{ n: number }[]>`select count(*)::int as n from sync_changes where tbl = 'units'`)[0]!.n;
      const start = await total(web);

      // website, one PC that has read the first five: only those five go
      await web`insert into sync_peers (node, x, s) values ('S1', ${webRows[4]!.x}, ${webRows[4]!.s})`;
      let r = await pruneSync(web);
      expect(await total(web)).toBe(start - 5);
      expect(r.changes).toBeGreaterThanOrEqual(5);
      expect(isBehind(webRows[4]!, await prunedUpTo(web))).toBe(false); // that PC is not behind
      expect(isBehind({ x: webRows[2]!.x, s: webRows[2]!.s }, await prunedUpTo(web))).toBe(true);

      // the PC not heard from for 31 days: it no longer holds the log; everything older than a week goes
      await web`update sync_peers set at = now() - interval '31 days'`;
      r = await pruneSync(web);
      expect(await total(web)).toBe(2); // today's two stay
      expect(isBehind(webRows[4]!, await prunedUpTo(web))).toBe(true); // … and it is now behind

      // a PC: nothing before its first upload, then what it uploaded
      const pcRows = [];
      for (let d = 20; d > 10; d--) pcRows.push(await add(pc, d));
      const pcStart = await total(pc);
      await pruneSync(pc);
      expect(await total(pc)).toBe(pcStart);
      await pc`insert into sync_meta (key, value) values ('sync.state', ${JSON.stringify({ push: pcRows[6] })})`;
      await pruneSync(pc);
      expect(await total(pc)).toBe(pcStart - 7);

      // conflicts: resolved and old go; open or recent stay
      await web`insert into sync_conflicts (tbl, uid, from_node, error, resolved_at) values
        ('units', gen_random_uuid(), 'S1', 'old', now() - interval '100 days'),
        ('units', gen_random_uuid(), 'S1', 'recent', now() - interval '5 days'),
        ('units', gen_random_uuid(), 'S1', 'open', null)`;
      r = await pruneSync(web);
      expect(r.conflicts).toBe(1);
      expect((await web<{ error: string }[]>`select error from sync_conflicts order by error`).map((c) => c.error)).toEqual(["open", "recent"]);

      // the nightly part of Clean up: old finished jobs only
      await web`insert into jobs (kind, status, created_at, finished_at) values
        ('x', 'done', now() - interval '40 days', now() - interval '40 days'),
        ('x', 'done', now() - interval '2 days', now() - interval '2 days'),
        ('x', 'queued', now() - interval '40 days', null)`;
      const { nightlyCleanup } = await import("../src/lib/services/db-cleanup");
      const done = await nightlyCleanup();
      expect(done.jobs).toBe(1);
      expect((await web<{ n: number }[]>`select count(*)::int as n from jobs where kind = 'x'`)[0]!.n).toBe(2);
    } finally {
      await web.end(); await pc.end();
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 120_000);
});
