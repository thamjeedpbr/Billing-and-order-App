import "../src/lib/env/load";
import { describe, expect, it, vi, beforeAll, afterAll } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "../src/lib/db/schema";
import { renderToString } from "react-dom/server";
import { createElement } from "react";

/**
 * Super admin › Server (services/server-health.ts): what the screen gets on a machine that isn't the VPS (this one) —
 * the machine's figures, the database size and the job queue — and that the screen renders it. Uses a jobs table of
 * its own in a disposable schema of the test database.
 */
const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getControlDb: async () => h.db, getDb: async () => h.db }));
vi.mock("@/lib/auth/session", async (orig) => {
  const m = await orig<typeof import("../src/lib/auth/session")>();
  const s = async () => ({ user: { id: 1, isSuperAdmin: true } }) as never;
  return { ...m, requireSuperAdmin: s, requireSession: s, getSession: s };
});

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const SCHEMA = `server_health_${process.pid}`;

run("Super admin › Server", () => {
  let client: postgres.Sql;
  beforeAll(async () => {
    client = postgres(url!, { prepare: false, max: 1, onnotice: () => {} , connection: { search_path: `${SCHEMA},public` } });
    await client.unsafe(`create schema ${SCHEMA}; create table ${SCHEMA}.jobs (id serial primary key, kind text not null, class text not null,
      status text not null, run_after timestamptz not null default now(), locked_at timestamptz, started_at timestamptz, finished_at timestamptz, created_at timestamptz not null default now())`);
    await client.unsafe(`insert into ${SCHEMA}.jobs (kind, class, status, run_after, locked_at, finished_at, started_at) values
      ('whatsapp_send', 'light', 'queued', now() - interval '20 minutes', null, null, null),
      ('whatsapp_send', 'light', 'queued', now() - interval '5 minutes', null, null, null),
      ('whatsapp_send', 'light', 'queued', now() + interval '1 hour', null, null, null),
      ('zatca_submit', 'light', 'running', now() - interval '1 hour', now() - interval '30 minutes', null, now() - interval '30 minutes'),
      ('zatca_submit', 'light', 'failed', now() - interval '2 hours', null, null, now() - interval '2 hours'),
      ('asp_send', 'light', 'failed', now() - interval '3 days', null, null, now() - interval '3 days'),
      ('ai_prune', 'light', 'done', now() - interval '1 hour', null, now() - interval '10 minutes', now() - interval '11 minutes')`);
    h.db = drizzle(client, { schema, casing: "snake_case" });
  });
  afterAll(async () => { await client.unsafe(`drop schema ${SCHEMA} cascade`); await client.end(); });

  it("reads this machine, the database and the queue, and the screen renders it", { timeout: 20000 }, async () => {
    const { serverHealthNow, serverHealthView } = await import("../src/lib/services/server-health");
    const r = await serverHealthNow({});
    if (!r.ok) throw new Error(r.error.message);
    const v = r.data;
    expect(v.host).toBe("node"); // not the VPS layout, not Workers
    expect(v.machine!.cores).toBeGreaterThan(0);
    expect(v.machine!.memory.total).toBeGreaterThan(v.machine!.memory.available);
    expect(v.machine!.disks.length).toBeGreaterThan(0);
    expect(v.machine!.cpu!.busy).toBeGreaterThanOrEqual(0);
    expect(v.app!.instances).toEqual([]); // only the VPS has billing@ copies
    expect(v.database.size).toBeGreaterThan(0);

    const wa = v.jobs.rows.find((x) => x.kind === "whatsapp_send")!;
    expect(wa).toMatchObject({ ready: 2, later: 1, running: 0, stuck: 0, failedDay: 0 });
    expect(Date.now() - new Date(wa.oldestReady!).getTime()).toBeGreaterThan(19 * 60_000);
    expect(v.jobs.rows.find((x) => x.kind === "zatca_submit")).toMatchObject({ ready: 0, running: 1, stuck: 1, failedDay: 1 });
    expect(v.jobs.rows.find((x) => x.kind === "asp_send")).toBeUndefined(); // failed 3 days ago: not today's
    expect(v.jobs.rows.find((x) => x.kind === "ai_prune")).toBeUndefined(); // done
    expect(v.jobs.lastDone).not.toBeNull();

    const { ServerHealth } = await import("../src/components/admin/ServerHealth");
    const html = renderToString(createElement(ServerHealth, { initial: await serverHealthView() }));
    expect(html).toContain("CPU in use");
    expect(html).toContain("whatsapp_send");
    expect(html).toContain("1 stuck");
    // on Cloudflare: no machine, no app box — only the database and the queue
    const cf = renderToString(createElement(ServerHealth, { initial: { ...v, host: "workers", machine: null, app: null } }));
    expect(cf).toContain("Cloudflare Workers");
    expect(cf).not.toContain("CPU in use");
  });
});
