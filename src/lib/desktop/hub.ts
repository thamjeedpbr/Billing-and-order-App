import "server-only";
import { createHash } from "node:crypto";
import type { Sql } from "postgres";
import { AppError } from "@/lib/errors";
import { approvalCode, type DeviceCred, type GateAnswer } from "./hub-id";

/**
 * docs/18 §7h — the shop PC (hub) dashboard, server side: the devices on its Wi-Fi, how the PC is doing, and why a
 * counter might not find it. Desktop only (Node): os / fs / net are imported where used.
 */

export type ApprovalMode = "auto" | "ask";
const APPROVAL_KEY = "hub.approval";
/** a device whose last request is newer than this is "online" */
export const ONLINE_MS = 3 * 60_000;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export async function hubBusinessId(sql: Sql): Promise<number | null> {
  const [b] = await sql<{ id: string }[]>`select id::text as id from businesses order by id limit 1`;
  return b ? Number(b.id) : null;
}

export async function approvalMode(sql: Sql): Promise<ApprovalMode> {
  const [r] = await sql<{ v: string }[]>`select value as v from sync_meta where key = ${APPROVAL_KEY}`;
  try { return r && JSON.parse(r.v) === "ask" ? "ask" : "auto"; } catch { return "auto"; }
}
export async function setApprovalMode(sql: Sql, mode: ApprovalMode) {
  await sql`insert into sync_meta (key, value) values (${APPROVAL_KEY}, ${JSON.stringify(mode)}) on conflict (key) do update set value = excluded.value`;
}

/** This PC's own IPv4 / IPv6 addresses: a request from one of them is the shop PC itself. */
async function ownAddresses(): Promise<Set<string>> {
  const os = await import("node:os");
  return new Set(Object.values(os.networkInterfaces()).flat().filter((a) => !!a).map((a) => a!.address.replace(/^::ffff:/, "")));
}
export async function pcName(): Promise<string> {
  return (await import("node:os")).hostname().replace(/\.local$/i, "").slice(0, 40);
}

/** A name for a browser from its user agent: "Chrome on Android", "Safari on iPhone"… */
export function browserName(ua: string | null): string {
  const u = ua ?? "";
  const os = /Android/.test(u) ? "Android" : /iPhone/.test(u) ? "iPhone" : /iPad/.test(u) ? "iPad" : /Windows/.test(u) ? "Windows" : /Mac OS X/.test(u) ? "Mac" : /CrOS/.test(u) ? "Chromebook" : /SMART-TV|Tizen|Web0S|AFT|BRAVIA/i.test(u) ? "TV" : /Linux/.test(u) ? "Linux" : "";
  const b = /Edg\//.test(u) ? "Edge" : /SamsungBrowser/.test(u) ? "Samsung Internet" : /Firefox\//.test(u) ? "Firefox" : /Chrome\//.test(u) ? "Chrome" : /Safari\//.test(u) ? "Safari" : "Browser";
  return os ? `${b} on ${os}` : b;
}

type Row = { id: string; status: "pending" | "active" | "off"; secret_hash: string; off_reason: string | null; name: string; seen_ms: string; ip: string | null };

/**
 * One device's request reached the shop PC (via the proxy, a few seconds apart at most): who is it, may it go on?
 * A new device is added — active, or waiting when the owner asks to approve new ones. Its last-seen, address and who
 * is signed in are written at most every 20 s.
 */
export async function gateDevice(sql: Sql, v: { ip: string; cred: DeviceCred | null; ua: string | null; authUserId: string | null }): Promise<GateAnswer> {
  if ((await ownAddresses()).has(v.ip)) return { status: "self" };
  const pc = await pcName();
  const cred = v.cred;
  const biz = await hubBusinessId(sql);
  if (!cred || !biz) return { status: "active" };
  const code = approvalCode(cred.key);
  const find = async () => (await sql<Row[]>`select id::text as id, status, secret_hash, off_reason, name, ip,
    (extract(epoch from now() - last_seen_at) * 1000)::bigint::text as seen_ms
    from hub_devices where business_id = ${biz} and device_key = ${cred.key}`)[0];
  let row = await find();
  if (!row) {
    const status = (await approvalMode(sql)) === "ask" ? "pending" : "active";
    await sql`insert into hub_devices (business_id, device_key, secret_hash, name, kind, via, user_agent, app_version, ip, status, last_auth_user_id, approved_at)
      values (${biz}, ${cred.key}, ${sha(cred.secret)}, ${cred.name ?? browserName(v.ua)}, ${cred.kind}, ${cred.via}, ${v.ua}, ${cred.app}, ${v.ip}, ${status},
        ${v.authUserId}, ${status === "active" ? sql`now()` : null})
      on conflict (business_id, device_key) do nothing`;
    row = await find();
    if (!row) return { status: "active" };
  }
  // the right id with the wrong secret: a copy of another device's id — never let it in as that device
  if (row.secret_hash !== sha(cred.secret)) return { status: "mismatch", code, pc };
  if (Number(row.seen_ms) > 20_000 || row.ip !== v.ip) {
    await sql`update hub_devices set last_seen_at = now(), ip = ${v.ip}, user_agent = ${v.ua}, app_version = coalesce(${cred.app}, app_version),
      last_auth_user_id = coalesce(${v.authUserId}, last_auth_user_id) where id = ${row.id}`;
  }
  return { status: row.status, code, reason: row.off_reason, pc, name: row.name };
}

export type HubDevice = {
  id: number; name: string; kind: "pc" | "tablet" | "browser"; via: "desktop" | "android" | "cookie"; status: "pending" | "active" | "off";
  ip: string | null; appVersion: string | null; userAgent: string | null; online: boolean; lastSeenAt: string; firstSeenAt: string;
  offReason: string | null; offAt: string | null; offBy: string | null; signedIn: string | null; code: string;
};

export async function listDevices(sql: Sql, businessId: number): Promise<HubDevice[]> {
  const rows = await sql<Array<Record<string, string | null>>>`
    select d.id::text as id, d.name, d.kind, d.via, d.status, d.ip, d.app_version, d.user_agent, d.device_key, d.off_reason, d.off_by,
      d.off_at::text as off_at, d.last_seen_at::text as last_seen_at, d.first_seen_at::text as first_seen_at,
      (d.last_seen_at > now() - make_interval(secs => ${ONLINE_MS / 1000}))::text as online, trim(u.first_name || ' ' || coalesce(u.last_name, '')) as user_name
    from hub_devices d left join users u on u.auth_user_id::text = d.last_auth_user_id and u.business_id = d.business_id
    where d.business_id = ${businessId}
    order by (d.status = 'pending') desc, (d.status = 'off'), d.last_seen_at desc`;
  return rows.map((r) => ({
    id: Number(r.id), name: r.name!, kind: r.kind as HubDevice["kind"], via: r.via as HubDevice["via"], status: r.status as HubDevice["status"],
    ip: r.ip ?? null, appVersion: r.app_version ?? null, userAgent: r.user_agent ?? null, online: r.online === "true", lastSeenAt: r.last_seen_at!, firstSeenAt: r.first_seen_at!,
    offReason: r.off_reason ?? null, offAt: r.off_at ?? null, offBy: r.off_by ?? null, signedIn: r.user_name ?? null, code: approvalCode(r.device_key!),
  }));
}

/** The owner's changes to one device. Turning off / back on takes effect within a few seconds (the proxy's cache). */
export async function changeDevice(sql: Sql, businessId: number, id: number, op:
  | { op: "approve" } | { op: "on" } | { op: "off"; reason: string | null; by: string } | { op: "rename"; name: string } | { op: "remove" }) {
  await sql.begin(async (tx) => {
    const [d] = await tx<{ id: string }[]>`select id::text as id from hub_devices where business_id = ${businessId} and id = ${id} for update`;
    if (!d) throw new AppError("That device isn't on the list any more.");
    if (op.op === "approve" || op.op === "on") await tx`update hub_devices set status = 'active', approved_at = coalesce(approved_at, now()), off_reason = null, off_at = null, off_by = null where id = ${id}`;
    else if (op.op === "off") await tx`update hub_devices set status = 'off', off_reason = ${op.reason}, off_at = now(), off_by = ${op.by} where id = ${id}`;
    else if (op.op === "rename") await tx`update hub_devices set name = ${op.name} where id = ${id}`;
    else await tx`delete from hub_devices where id = ${id}`;
  });
}

// ─── Health ────────────────────────────────────────────────────────────────────────────────────────────────────────

type CpuTimes = { idle: number; total: number };
// the previous reading, to turn the OS's running totals into "% busy since then" — numbers, not an I/O object
const prevCpu = ((globalThis as { __boHubCpu?: { v: CpuTimes | null } }).__boHubCpu ??= { v: null });

async function cpuTimes(): Promise<CpuTimes> {
  const os = await import("node:os");
  let idle = 0, total = 0;
  for (const c of os.cpus()) { idle += c.times.idle; total += c.times.idle + c.times.user + c.times.sys + c.times.nice + c.times.irq; }
  return { idle, total };
}
async function cpuPct(): Promise<number> {
  const now = await cpuTimes();
  const was = prevCpu.v;
  prevCpu.v = now;
  if (!was || now.total <= was.total) {
    // first reading: measure over a quarter second
    await new Promise((r) => setTimeout(r, 250));
    const b = await cpuTimes();
    prevCpu.v = b;
    return b.total > now.total ? Math.round((1 - (b.idle - now.idle) / (b.total - now.total)) * 1000) / 10 : 0;
  }
  return Math.round((1 - (now.idle - was.idle) / (now.total - was.total)) * 1000) / 10;
}

async function disk(): Promise<{ free: number; total: number } | null> {
  try {
    const fs = await import("node:fs/promises");
    const s = await fs.statfs(process.env.DESKTOP_DATA_DIR || process.cwd());
    return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
  } catch { return null; }
}

async function devicesOnline(sql: Sql, businessId: number): Promise<number> {
  const [r] = await sql<{ n: number }[]>`select count(*)::int as n from hub_devices where business_id = ${businessId} and status = 'active'
    and last_seen_at > now() - make_interval(secs => ${ONLINE_MS / 1000})`;
  return r?.n ?? 0;
}

export type HubNow = {
  /** when these numbers were read (ms) */ at: number;
  pc: string; os: string; cores: number; cpuModel: string; cpuPct: number; memUsed: number; memTotal: number; appRss: number;
  diskFree: number | null; diskTotal: number | null; uptimeS: number; appUptimeS: number; devicesOnline: number;
  dbBytes: number | null; dbConnections: number | null; dbMaxConnections: number | null; lastBillAt: string | null;
};

export async function hubNow(sql: Sql, businessId: number): Promise<HubNow> {
  const os = await import("node:os");
  const [cpu, d, online, db, bill] = await Promise.all([
    cpuPct(), disk(), devicesOnline(sql, businessId),
    sql<{ b: string; c: number; m: string }[]>`select pg_database_size(current_database())::text as b,
      (select count(*)::int from pg_stat_activity where datname = current_database()) as c, current_setting('max_connections') as m`.catch(() => []),
    sql<{ at: string | null }[]>`select max(created_at)::text as at from documents where business_id = ${businessId}`.catch(() => []),
  ]);
  const cpus = os.cpus();
  return {
    at: Date.now(), pc: await pcName(), os: osLabel(os.platform(), os.release()), cores: cpus.length, cpuModel: cpus[0]?.model?.trim() ?? "",
    cpuPct: cpu, memUsed: os.totalmem() - os.freemem(), memTotal: os.totalmem(), appRss: process.memoryUsage().rss,
    diskFree: d?.free ?? null, diskTotal: d?.total ?? null, uptimeS: Math.round(os.uptime()), appUptimeS: Math.round(process.uptime()),
    devicesOnline: online, dbBytes: db[0] ? Number(db[0].b) : null, dbConnections: db[0]?.c ?? null, dbMaxConnections: db[0] ? Number(db[0].m) : null,
    lastBillAt: bill[0]?.at ?? null,
  };
}

function osLabel(platform: string, release: string): string {
  if (platform === "win32") { const build = Number(release.split(".")[2] ?? 0); return build >= 22000 ? "Windows 11" : "Windows 10"; }
  if (platform === "darwin") return `macOS (Darwin ${release.split(".")[0]})`;
  return platform;
}

/** One sample a minute (the desktop shell calls /api/hub/sample); samples older than 7 days go. */
export async function sampleHub(sql: Sql): Promise<void> {
  const biz = await hubBusinessId(sql);
  if (!biz) return;
  const n = await hubNow(sql, biz);
  await sql.begin(async (tx) => {
    await tx`insert into hub_metrics (business_id, cpu_pct, mem_used, mem_total, disk_free, disk_total, app_rss, db_bytes, devices_online)
      values (${biz}, ${n.cpuPct}, ${n.memUsed}, ${n.memTotal}, ${n.diskFree}, ${n.diskTotal}, ${n.appRss}, ${n.dbBytes}, ${n.devicesOnline})`;
    await tx`delete from hub_metrics where business_id = ${biz} and at < now() - interval '7 days'`;
  });
}

export type HubSample = { at: string; cpu: number; mem: number; devices: number };
export async function hubHistory(sql: Sql, businessId: number, hours: number): Promise<HubSample[]> {
  // at most ~300 points: average into buckets
  const bucket = Math.max(60, Math.round((hours * 3600) / 300));
  const rows = await sql<{ at: string; cpu: number; mem: number; dev: number }[]>`
    select to_timestamp(floor(extract(epoch from at) / ${bucket}) * ${bucket})::text as at, avg(cpu_pct)::float8 as cpu,
      avg(mem_used::float8 / nullif(mem_total, 0) * 100)::float8 as mem, max(devices_online)::int as dev
    from hub_metrics where business_id = ${businessId} and at > now() - make_interval(hours => ${hours})
    group by 1 order by 1`;
  return rows.map((r) => ({ at: r.at, cpu: Math.round(r.cpu * 10) / 10, mem: Math.round((r.mem ?? 0) * 10) / 10, devices: r.dev }));
}

// ─── What the desktop shell found out about this PC (it can run OS tools; the app server can't) ──────────────────────

/** desktop/src/hub-probe.ts writes this to <userData>/hub-status.json every 5 minutes and on "Check again". */
export type HubProbe = {
  at: number; appVersion: string; platform: string;
  sleepMinutes: number | null;                   // null = couldn't tell; 0 = never sleeps
  firewall: "ok" | "missing" | "off" | "blocked" | "unknown"; firewallFixable: boolean;
  networkName: string | null; networkCategory: string | null; // Windows: Private / Public / DomainAuthenticated
  dhcp: boolean | null; gateway: string | null; mac: string | null; iface: string | null;
  discovery: boolean | null;                     // answered our own "who's there?"
  otherHubs: Array<{ name: string; address: string; port: number }>;
  lastBackupAt: number | null; backupDir: string | null; sharing: boolean; port: number | null;
};

export async function readProbe(): Promise<HubProbe | null> {
  const dir = process.env.DESKTOP_DATA_DIR;
  if (!dir) return null;
  try {
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    return JSON.parse(await fs.readFile(path.join(dir, "hub-status.json"), "utf8")) as HubProbe;
  } catch { return null; }
}

/** Can a device on the Wi-Fi open this PC? Tried from this PC on each of its Wi-Fi addresses. */
export async function portReachable(): Promise<Array<{ address: string; ok: boolean; ms: number }>> {
  const { lanAddressList } = await import("./lan");
  const net = await import("node:net");
  const port = Number(process.env.PORT ?? 3017);
  return Promise.all((await lanAddressList()).map((address) => new Promise<{ address: string; ok: boolean; ms: number }>((resolve) => {
    const t = Date.now();
    const s = net.connect({ host: address, port });
    const done = (ok: boolean) => { s.destroy(); resolve({ address, ok, ms: Date.now() - t }); };
    s.setTimeout(1500, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  })));
}
