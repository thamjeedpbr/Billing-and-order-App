"use server";
import path from "node:path";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { superAction } from "@/lib/actions";
import { requireSuperAdmin } from "@/lib/auth/session";
import { getControlDb } from "@/lib/db/client";
import { cpuShare, parseCpuMax, parseCpuStatUsage, parseMeminfo, parseMemoryMax, parseMounts, parseProcStat, procStartTicks } from "@/lib/server-health/parse";

/**
 * Super admin › Server: how the machine the app runs on is doing (deploy/vps). On the VPS, Node reads /proc, the
 * systemd cgroups of billing.slice and statfs() — no command is run, nothing needs root. On Cloudflare Workers there
 * is no machine to read: only the database size and the job queue are shown.
 */
const isWorkers = typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";
/** the two copies systemd runs (deploy/vps/billing@.service) */
const PORTS = () => (process.env.BILLING_PORTS ?? "3101,3102").split(",").map((p) => Number(p.trim())).filter((p) => p > 0 && p < 65536);
const APP_DIR = () => process.env.BILLING_APP_DIR || "/var/www/billing";
const CGROUP = "/sys/fs/cgroup";
const SAMPLE_MS = 400;

export type Disk = { mount: string; device: string; type: string; size: number; used: number; free: number };
export type Instance = {
  port: number; unit: string; up: boolean; health: "up" | "db_down" | "down"; self: boolean;
  memory: number | null; cpu: number | null; startedAt: string | null;
};
export type JobRow = { kind: string; class: string; ready: number; later: number; running: number; stuck: number; failedDay: number; oldestReady: string | null };
export type ServerHealth = {
  host: "vps" | "node" | "workers";
  at: string;
  machine: null | {
    hostname: string; os: string; cores: number; uptimeSec: number;
    load: [number, number, number];
    cpu: { busy: number; iowait: number; steal: number } | null;
    memory: { total: number; used: number; available: number; swapTotal: number; swapUsed: number };
    disks: Disk[];
  };
  app: null | {
    node: string; pid: number; rss: number; heapUsed: number;
    slice: { memory: number | null; memoryMax: number | null; cores: number | null } | null;
    instances: Instance[];
    releases: number | null;
    build: { running: boolean; memory: number | null };
  };
  database: { size: number | null; tables: Array<{ name: string; size: number }>; error?: string };
  jobs: { rows: JobRow[]; lastDone: string | null; error?: string };
};

async function readText(p: string): Promise<string | null> {
  try { return await (await import("node:fs/promises")).readFile(p, "utf8"); } catch { return null; }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A copy's /api/health: answers with ok (up), answers without its database (db_down), or not at all (down). */
async function health(port: number): Promise<Instance["health"]> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000), cache: "no-store" });
    return r.ok ? "up" : r.status === 503 ? "db_down" : "down";
  } catch { return "down"; }
}

async function machine(): Promise<NonNullable<ServerHealth["machine"]>> {
  const os = await import("node:os");
  const fs = await import("node:fs/promises");
  const [stat1, meminfoText, mountsText] = await Promise.all([readText("/proc/stat"), readText("/proc/meminfo"), readText("/proc/mounts")]);
  // CPU: two samples SAMPLE_MS apart (/proc/stat on Linux — it also has disk wait and VPS steal; os.cpus() elsewhere)
  const fromOs = () => os.cpus().reduce((a, c) => {
    const busy = c.times.user + c.times.nice + c.times.sys + c.times.irq;
    return { busy: a.busy + busy, idle: a.idle + c.times.idle, iowait: 0, steal: 0, total: a.total + busy + c.times.idle };
  }, { busy: 0, idle: 0, iowait: 0, steal: 0, total: 0 });
  const a = stat1 ? parseProcStat(stat1) : fromOs();
  await sleep(SAMPLE_MS);
  const stat2 = stat1 ? await readText("/proc/stat") : null;
  const b = stat1 ? (stat2 ? parseProcStat(stat2) : null) : fromOs();
  const mi = meminfoText ? parseMeminfo(meminfoText) : null;
  const total = mi?.total ?? os.totalmem();
  const available = mi?.available ?? os.freemem();
  const mounts = mountsText ? parseMounts(mountsText) : [{ device: "/", mount: "/", type: "" }];
  const disks: Disk[] = [];
  for (const m of mounts) {
    try {
      const s = await fs.statfs(m.mount);
      const size = s.blocks * s.bsize;
      // `free` is what the app's user can use (bavail): the reserved root blocks don't count
      disks.push({ ...m, size, used: size - s.bfree * s.bsize, free: s.bavail * s.bsize });
    } catch { /* not readable from this service (ProtectHome etc.) */ }
  }
  let osName = `${os.type()} ${os.release()}`;
  const rel = await readText("/etc/os-release");
  const pretty = rel && /^PRETTY_NAME="?([^"\n]+)"?/m.exec(rel)?.[1];
  if (pretty) osName = pretty;
  return {
    hostname: os.hostname(), os: osName, cores: os.cpus().length || 1, uptimeSec: Math.round(os.uptime()),
    load: os.loadavg().map((x) => Math.round(x * 100) / 100) as [number, number, number],
    cpu: a && b ? cpuShare(a, b) : null,
    memory: { total, available, used: total - available, swapTotal: mi?.swapTotal ?? 0, swapUsed: (mi?.swapTotal ?? 0) - (mi?.swapFree ?? 0) },
    disks,
  };
}

/** A copy's CPU time so far (cgroup cpu.stat, microseconds) and when it was read. */
type CpuRead = { used: number | null; at: number };
async function cpuRead(port: number): Promise<CpuRead> {
  const text = await readText(`${CGROUP}/billing.slice/billing@${port}.service/cpu.stat`);
  return { used: parseCpuStatUsage(text), at: performance.now() };
}

/** One copy: its cgroup (memory, CPU over the sample, start time) and its health check. */
async function instance(port: number, sampleStart: Map<number, CpuRead>, bootSec: number | null): Promise<Instance> {
  const unit = `billing@${port}.service`;
  const dir = `${CGROUP}/billing.slice/${unit}`;
  const [mem, after, procs, h] = await Promise.all([readText(`${dir}/memory.current`), cpuRead(port), readText(`${dir}/cgroup.procs`), health(port)]);
  const before = sampleStart.get(port);
  // the real time between the two readings, not SAMPLE_MS: the machine's own readings (every disk's statfs) sit in between
  const windowUsec = before ? (after.at - before.at) * 1000 : 0;
  const pid = procs?.split("\n").find(Boolean);
  let startedAt: string | null = null;
  if (pid && bootSec) {
    const ticks = procStartTicks((await readText(`/proc/${pid}/stat`)) ?? "");
    if (ticks != null) startedAt = new Date((bootSec + ticks / 100) * 1000).toISOString(); // USER_HZ is 100 on Linux
  }
  return {
    port, unit, health: h, up: h !== "down", self: Number(process.env.PORT) === port,
    memory: mem ? Number(mem.trim()) || null : null,
    // share of ONE core over the sample
    cpu: after.used != null && before?.used != null && windowUsec > 0 ? Math.max(0, (after.used - before.used) / windowUsec) : null,
    startedAt,
  };
}

async function app(host: ServerHealth["host"], sample: () => Promise<void>): Promise<NonNullable<ServerHealth["app"]>> {
  const fs = await import("node:fs/promises");
  const ports = host === "vps" ? PORTS() : [];
  // CPU of each copy over the same window as the machine's sample
  const start = new Map<number, CpuRead>();
  for (const p of ports) start.set(p, await cpuRead(p));
  await sample();
  const btime = Number(/^btime\s+(\d+)/m.exec((await readText("/proc/stat")) ?? "")?.[1]) || null;
  const [instances, sliceMem, sliceMax, sliceCpu, buildMem, releases] = await Promise.all([
    Promise.all(ports.map((p) => instance(p, start, btime))),
    readText(`${CGROUP}/billing.slice/memory.current`), readText(`${CGROUP}/billing.slice/memory.max`), readText(`${CGROUP}/billing.slice/cpu.max`),
    readText(`${CGROUP}/system.slice/billing-update.service/memory.current`),
    fs.readdir(path.join(APP_DIR(), "releases")).then((r) => r.filter((n) => /^\d{14}-[0-9a-f]{7}$/.test(n)).length, () => null),
  ]);
  const mu = process.memoryUsage();
  return {
    node: process.version, pid: process.pid, rss: mu.rss, heapUsed: mu.heapUsed,
    slice: sliceMem || sliceMax ? { memory: sliceMem ? Number(sliceMem.trim()) || null : null, memoryMax: parseMemoryMax(sliceMax), cores: parseCpuMax(sliceCpu) } : null,
    instances,
    releases,
    // billing-update.service's cgroup exists only while an update runs (Super admin › Updates)
    build: { running: buildMem != null, memory: buildMem ? Number(buildMem.trim()) || null : null },
  };
}

async function database(): Promise<ServerHealth["database"]> {
  try {
    const db = await getControlDb();
    const [s] = await db.execute<{ size: string }>(sql`select pg_database_size(current_database())::text as size`);
    const tables = await db.execute<{ name: string; size: string }>(sql`
      select c.relname as name, pg_total_relation_size(c.oid)::text as size from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') order by pg_total_relation_size(c.oid) desc limit 6`);
    return { size: s ? Number(s.size) : null, tables: tables.map((t) => ({ name: t.name, size: Number(t.size) })) };
  } catch (e) {
    console.error("server health: database size", e instanceof Error ? e.message : e);
    return { size: null, tables: [], error: "The database size couldn't be read." };
  }
}

/** The light/heavy job queue of this server's main database (docs/12): what waits, runs, is stuck or failed today. */
async function jobs(): Promise<ServerHealth["jobs"]> {
  try {
    const db = await getControlDb();
    const rows = await db.execute<{ kind: string; class: string; ready: number; later: number; running: number; stuck: number; failed_day: number; oldest_ready: string | null }>(sql`
      select kind, class,
        count(*) filter (where status = 'queued' and run_after <= now())::int as ready,
        count(*) filter (where status = 'queued' and run_after > now())::int as later,
        count(*) filter (where status = 'running')::int as running,
        count(*) filter (where status = 'running' and locked_at < now() - interval '10 minutes')::int as stuck,
        count(*) filter (where status = 'failed')::int as failed_day,
        min(run_after) filter (where status = 'queued' and run_after <= now()) as oldest_ready
      from jobs
      where status in ('queued', 'running') or (status = 'failed' and coalesce(finished_at, started_at, created_at) > now() - interval '1 day')
      group by kind, class order by count(*) filter (where status = 'queued' and run_after <= now()) desc, kind`);
    const [last] = await db.execute<{ at: string | null }>(sql`select max(finished_at) as at from jobs where status = 'done'`);
    const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
    return {
      rows: rows.map((r) => ({ kind: r.kind, class: r.class, ready: r.ready, later: r.later, running: r.running, stuck: r.stuck, failedDay: r.failed_day, oldestReady: iso(r.oldest_ready) })),
      lastDone: iso(last?.at),
    };
  } catch (e) {
    console.error("server health: jobs", e instanceof Error ? e.message : e);
    return { rows: [], lastDone: null, error: "The job queue couldn't be read." };
  }
}

async function where(): Promise<ServerHealth["host"]> {
  if (isWorkers) return "workers";
  const fs = await import("node:fs/promises");
  const vps = await fs.access(`${CGROUP}/billing.slice`).then(() => true, () => false) || await fs.access(path.join(APP_DIR(), "current")).then(() => true, () => false);
  return vps ? "vps" : "node";
}

async function read(): Promise<ServerHealth> {
  const host = await where();
  const [db, queue, m] = await Promise.all([
    database(), jobs(),
    host === "workers" ? null : (async () => {
      // the machine's CPU sample and the copies' CPU sample share one window
      let m!: NonNullable<ServerHealth["machine"]>;
      const a = await app(host, async () => { m = await machine(); });
      return { m, a };
    })(),
  ]);
  return { host, at: new Date().toISOString(), machine: m?.m ?? null, app: m?.a ?? null, database: db, jobs: queue };
}

export async function serverHealthView(): Promise<ServerHealth> {
  await requireSuperAdmin();
  return read();
}

/** What the screen refreshes every few seconds while it is open. */
export const serverHealthNow = superAction({
  schema: z.object({}),
  run: async () => read(),
});
