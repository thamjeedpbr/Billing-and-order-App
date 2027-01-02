import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import postgres from "postgres";

/**
 * Next loads lib/db/client.ts once for pages and once more for route handlers in the same process (separate bundles).
 * Both copies must use one connection pool per database, or the app opens twice the connections it should
 * (EMAXCONNSESSION, deploy/vps/PERFORMANCE.md finding 15). vi.resetModules() gives a second copy the same way.
 */
const url = process.env.DATABASE_URL ?? ""; // TEST_DATABASE_URL, or "" (setup-db.ts)
const APP = "pool_shared_test";
type Mod = typeof import("@/lib/db/client");
type G = { __boDbPools?: Record<"control" | "byUrl", Map<string, { end: () => Promise<void> }>> };
const g = globalThis as G;

async function closePools() {
  const p = g.__boDbPools;
  if (!p) return;
  await Promise.all([...p.control.values(), ...p.byUrl.values()].map((c) => c.end()));
  p.control.clear();
  p.byUrl.clear();
}
const copy = async (): Promise<Mod> => { vi.resetModules(); return import("@/lib/db/client"); };

describe.skipIf(!url)("one connection pool per database in a process", () => {
  const named = url + (url.includes("?") ? "&" : "?") + `application_name=${APP}`;
  const watch = url ? postgres(url, { max: 1, prepare: false }) : null!;
  const open = async () => (await watch`select count(*)::int as n from pg_stat_activity where application_name = ${APP}`)[0]!.n as number;
  const busy = (db: Awaited<ReturnType<Mod["getControlDb"]>>) => Array.from({ length: 12 }, () => db.execute(sql`select pg_sleep(0.1)`));

  beforeEach(async () => { await closePools(); vi.stubEnv("DATABASE_URL", named); });
  afterAll(async () => { await closePools(); await watch.end(); vi.unstubAllEnvs(); });

  it("the control database: two copies of the module share 5 connections", async () => {
    const [a, b] = [await copy(), await copy()];
    expect(a).not.toBe(b);
    const [da, db] = [await a.getControlDb(), await b.getControlDb()];
    expect(da.$client).toBe(db.$client);
    expect(da).not.toBe(db); // each copy keeps its own wrapper (log-frame.ts)
    await Promise.all([...busy(da), ...busy(db)]);
    expect(await open()).toBe(5);
  });

  it("a business's own database: two copies share 2 connections", async () => {
    const [a, b] = [await copy(), await copy()];
    const [da, db] = [a.dbAt(named), b.dbAt(named)];
    await Promise.all([...busy(da), ...busy(db)]);
    expect(await open()).toBe(2);
  });

  it("a stalled query makes every copy move to new connections", async () => {
    vi.stubEnv("DB_QUERY_TIMEOUT_MS", "150");
    const [a, b] = [await copy(), await copy()];
    const old = (await b.getControlDb()).$client;
    await expect((await a.getControlDb()).execute(sql`select pg_sleep(1)`)).rejects.toThrow();
    const [da, db] = [await a.getControlDb(), await b.getControlDb()];
    expect(db.$client).not.toBe(old);
    expect(db.$client).toBe(da.$client);
    expect([...(await db.execute(sql`select 1 as n`))]).toEqual([{ n: 1 }]);
    vi.stubEnv("DB_QUERY_TIMEOUT_MS", "");
  });

  it("a copy started on another address gets that database, not the first one's pool", async () => {
    const first = await (await copy()).getControlDb();
    vi.stubEnv("DATABASE_URL", `${named}_other`);
    expect((await (await copy()).getControlDb()).$client).not.toBe(first.$client);
  });

  it("each copy sees its own transactions' log frames", async () => {
    for (const load of [copy, copy]) {
      const m = await load();
      const { frameOf } = await import("@/lib/db/log-frame"); // the copy that client.ts just loaded
      await (await m.getControlDb()).transaction(async (tx) => { expect(frameOf(tx)).not.toBeNull(); });
    }
  });
});
