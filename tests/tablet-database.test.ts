import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import postgres from "postgres";
import type { PGlite } from "@electric-sql/pglite";
import { flushCount, openDatabase, appliedMigrations } from "../tablet/database";
import { PgBridge } from "../tablet/bridge";

/**
 * The tablet's database (docs/24 §3): PGlite with real flushing, behind the bridge the app's driver talks to. Needs no
 * outside database — PGlite runs inside the test — so it always runs.
 */
describe("tablet database", () => {
  let dir: string, db: PGlite, bridge: PgBridge, url: string;
  const logs: string[] = [];
  // the app's own driver settings (src/lib/db/client.ts): no prepared statements
  const client = (max = 1) => postgres(url, { prepare: false, max, onnotice: () => {}, connect_timeout: 5 });

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tablet-db-"));
    db = await openDatabase(path.join(dir, "pg"));
    bridge = new PgBridge(db, { port: 0, log: (l) => logs.push(l) });
    await bridge.listen();
    url = `postgres://postgres:postgres@127.0.0.1:${bridge.port}/postgres`;
    const sql = client();
    await sql`create table t (id int generated always as identity primary key, who text not null, n numeric(18,4) not null)`;
    await sql.end();
  }, 60_000);
  afterAll(async () => {
    await bridge.close();
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("flushes every commit to storage (as shipped, PGlite flushes none)", async () => {
    const sql = client();
    const [s] = await sql`select current_setting('fsync') as fsync, current_setting('wal_sync_method') as method`;
    expect(s).toMatchObject({ fsync: "on", method: "fsync" });
    const before = flushCount();
    for (let i = 0; i < 10; i++) await sql.begin(async (tx) => { await tx`insert into t (who, n) values ('flush', ${i})`; });
    expect(flushCount() - before).toBeGreaterThanOrEqual(10);
    // a read flushes nothing
    const mid = flushCount();
    await sql`select count(*) from t`;
    expect(flushCount()).toBe(mid);
    await sql.end();
  });

  it("keeps the data across a close and reopen, and reports the schema version", async () => {
    const other = path.join(dir, "pg2");
    const a = await openDatabase(other);
    expect(await appliedMigrations(a)).toBe(0);
    await a.exec("create schema drizzle; create table drizzle.__drizzle_migrations (id int); insert into drizzle.__drizzle_migrations values (1), (2), (3); create table kept (v text); insert into kept values ('still here')");
    await a.close();
    const b = await openDatabase(other);
    expect(await appliedMigrations(b)).toBe(3);
    expect((await b.query<{ v: string }>("select v from kept")).rows).toEqual([{ v: "still here" }]);
    await b.close();
  }, 60_000);

  it("gives each connection the right answer when two ask at the same time", async () => {
    // a query with parameters is two round trips for the driver; on a shared session those could cross
    const a = client(), b = client();
    // the two statements differ in their text, not only in their parameters: a crossed Parse would show
    const ask = (sql: postgres.Sql, who: string, i: number) => (who === "a"
      ? sql<{ who: string; i: number }[]>`select 'a' as who, ${i}::int as i`
      : sql<{ who: string; i: number }[]>`select 'b' as who, ${i}::int + 0 as i, ${who}::text as extra`).then((r) => r[0]!);
    const jobs: Promise<{ who: string; i: number; want: string }>[] = [];
    for (let i = 0; i < 150; i++) {
      jobs.push(ask(a, "a", i).then((r) => ({ ...r, want: `a${i}` })));
      jobs.push(ask(b, "b", i).then((r) => ({ ...r, want: `b${i}` })));
    }
    const got = await Promise.all(jobs);
    expect(got.filter((r) => `${r.who}${r.i}` !== r.want)).toEqual([]);
    await Promise.all([a.end(), b.end()]);
  });

  it("makes a second connection wait for an open transaction, then lets it through", async () => {
    const a = client(), b = client();
    await b`select 1`; // control: b works when nothing is open
    const order: string[] = [];
    let late: Promise<unknown> = Promise.resolve();
    await a.begin(async (tx) => {
      await tx`insert into t (who, n) values ('held', 1)`;
      late = b<{ c: number }[]>`select count(*)::int as c from t where who = 'held'`.then((r) => { order.push(`b saw ${r[0]!.c}`); });
      await new Promise((r) => setTimeout(r, 300));
      order.push("a commits");
    });
    await late;
    // b ran only after a's transaction ended, and saw its row: never inside it
    expect(order).toEqual(["a commits", "b saw 1"]);
    await Promise.all([a.end(), b.end()]);
  });

  it("rolls back what a connection had open when it drops, and carries on", async () => {
    const a = client();
    const reserved = await a.reserve();
    await reserved`begin`;
    await reserved`insert into t (who, n) values ('dropped', 1)`;
    await a.end({ timeout: 0 }); // the connection dies with its transaction open
    const b = client();
    const [r] = await b<{ c: number }[]>`select count(*)::int as c from t where who = 'dropped'`;
    expect(r!.c).toBe(0);
    await b.end();
  });

  it("survives a failing statement and a failing transaction", async () => {
    const sql = client();
    await expect(sql`select * from no_such_table`).rejects.toMatchObject({ code: "42P01" });
    await expect(sql.begin(async (tx) => { await tx`insert into t (who, n) values ('bad', 1)`; await tx`select 1/0`; })).rejects.toMatchObject({ code: "22012" });
    const [r] = await sql<{ c: number }[]>`select count(*)::int as c from t where who = 'bad'`;
    expect(r!.c).toBe(0);
    // numbers stay exact through the bridge
    const [n] = await sql<{ s: string }[]>`select (0.1::numeric(18,4) + 0.2::numeric(18,4))::text as s`;
    expect(n!.s).toBe("0.3000");
    await sql.end();
  });

  it("serves a pool of several connections without losing or mixing rows", { timeout: 30_000 }, async () => {
    const pool = client(4);
    await Promise.all(Array.from({ length: 40 }, (_, i) => pool.begin(async (tx) => {
      await tx`insert into t (who, n) values ('pool', ${i})`;
      const [r] = await tx<{ n: string }[]>`select n::text from t where who = 'pool' and n = ${i}`;
      expect(Number(r!.n)).toBe(i); // each transaction sees its own row
    })));
    const [r] = await pool<{ c: number; s: number }[]>`select count(*)::int as c, sum(n)::int as s from t where who = 'pool'`;
    expect(r).toMatchObject({ c: 40, s: 780 });
    await pool.end();
    expect(logs.filter((l) => /failed|could not/.test(l))).toEqual([]);
  });
});
