/**
 * The tablet's whole back end in ONE Node process (docs/24 §3): the database (PGlite, tablet/database.ts), its door
 * for the app's driver (tablet/bridge.ts) and the app server — the same Next.js standalone build a shop PC runs
 * (desktop/src/server.ts), started with APP_RUNTIME=desktop. The Android app starts this program and shows
 * http://127.0.0.1:<PORT> in its WebView. `pnpm build:android` bundles it as host.cjs.
 *
 * One process, not the PC's three (database, schema tool, server): a tablet starts it in a third of the time, uses
 * less memory, and Android has fewer child processes to kill (docs/24 §3.3b).
 *
 * Environment (set by the Android app; nothing is read from a .env):
 *   TABLET_DATA_DIR    the shop's data: pg/ (database), files/ (uploads), run/ (socket, pid), secret
 *   TABLET_SERVER_DIR  the unpacked build: app/ (server.js), drizzle/ (migrations)
 *   PORT, HOSTNAME     where the app server listens (default 3017 on 127.0.0.1)
 *   TABLET_PARENT_PIPE "1": stop when stdin closes — the Android app holds the other end, so this never outlives it
 *   TABLET_APP_VERSION the app's version, for licence renewals
 *   DESKTOP_APP_URL, DESKTOP_DEVICE_TOKEN, LICENCE_PUBLIC_KEY, DESKTOP_MACHINE_HASH   an activated tablet: the website,
 *                      its token, the licence key and this tablet's id (tablet/cloud.ts) — passed on to the app server
 *                      as on a PC, with DESKTOP_LICENCE_FILE = <data>/licence.txt
 *
 * Prints {"progress":"…"} lines while the first download runs, then one JSON line when the app can be shown:
 * {"ready":true,"port":…,"ms":…}. Exit codes: 2 bad environment,
 * 3 the data is from a newer app, 5 another host already runs on this data, 1 anything else.
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { appliedMigrations, flushCount, openDatabase } from "./database";
import { PgBridge } from "./bridge";
import { bootSchema, connect } from "../scripts/boot-schema";
import { setNode } from "../src/lib/sync/node";
import { cloudSync, readCloud, renew } from "./cloud";

const started = performance.now();
const since = () => Math.round(performance.now() - started);
const log = (line: string) => console.log(`[tablet ${new Date().toISOString()}] ${line}`);

function need(name: string): string {
  const v = process.env[name];
  if (!v) { console.error(`tablet host: ${name} is not set`); process.exit(2); }
  return v;
}

/** One host per data folder: two database processes on the same files would destroy them. */
function takeLock(runDir: string): () => void {
  const file = path.join(runDir, "host.pid");
  try {
    const other = Number(fs.readFileSync(file, "utf8"));
    if (other && other !== process.pid) {
      try { process.kill(other, 0); console.error(`tablet host: already running as process ${other}`); process.exit(5); } catch { /* that process is gone */ }
    }
  } catch { /* no lock yet */ }
  fs.writeFileSync(file, String(process.pid), { mode: 0o600 });
  return () => { try { if (Number(fs.readFileSync(file, "utf8")) === process.pid) fs.unlinkSync(file); } catch { /* gone */ } };
}

/** The app server's signing secret and the job-runner secret: made once per install, kept in the app's private storage. */
function loadSecrets(dataDir: string): { app: string; job: string } {
  const file = path.join(dataDir, "secret");
  try { return JSON.parse(fs.readFileSync(file, "utf8")) as { app: string; job: string }; } catch { /* first run */ }
  const s = { app: randomBytes(32).toString("hex"), job: randomBytes(24).toString("hex") };
  fs.writeFileSync(file, JSON.stringify(s), { mode: 0o600 });
  return s;
}

/** The first download finished on an earlier start (lib/sync/client.ts keeps `pull` in sync_meta once it has). */
async function downloadedBefore(url: string): Promise<boolean> {
  const c = connect(url);
  try {
    const [r] = await c<{ v: string }[]>`select value as v from sync_meta where key = 'sync.state'`;
    return !!r && !!(JSON.parse(r.v) as { pull?: unknown }).pull;
  } finally { await c.end(); }
}

async function main() {
  const dataDir = need("TABLET_DATA_DIR");
  const serverDir = need("TABLET_SERVER_DIR");
  const port = Number(process.env.PORT ?? 3017);
  const host = process.env.HOSTNAME ?? "127.0.0.1";
  const runDir = path.join(dataDir, "run");
  for (const d of [dataDir, runDir, path.join(dataDir, "files")]) fs.mkdirSync(d, { recursive: true });
  const unlock = takeLock(runDir);
  const secrets = loadSecrets(dataDir);
  const socket = path.join(runDir, "pg.sock");
  // a socket's path has a hard limit (104 bytes on a Mac, 108 on Linux/Android); past it the error is a misleading
  // "address in use". On a tablet it is ~60 bytes (/data/user/0/<app>/no_backup/offline/data/run/pg.sock).
  if (Buffer.byteLength(socket) > 100) { console.error(`tablet host: the data folder's path is too long for the database socket (${socket})`); process.exit(2); }
  const url = "postgres://postgres:postgres@localhost/postgres"; // the socket (DESKTOP_DB_SOCKET) is what is dialled
  const cloud = await readCloud(dataDir).catch((e: Error) => { console.error(`tablet host: ${e.message}`); process.exit(2); });
  const node = cloud?.licence?.node ?? null;

  // The app server starts at once — it needs the database only when the first request arrives.
  Object.assign(process.env, {
    NODE_ENV: "production", APP_RUNTIME: "desktop", PORT: String(port), HOSTNAME: host,
    DATABASE_URL: url, DESKTOP_DB_SOCKET: socket, APP_SECRET: secrets.app, JOB_RUNNER_SECRET: secrets.job,
    DESKTOP_DATA_DIR: path.join(dataDir, "files"), NEXT_TELEMETRY_DISABLED: "1",
    NEXT_MANUAL_SIG_HANDLE: "true", // this program stops the server itself, after the database is safely closed
    // an activated tablet: the app server checks the licence (read-only when it lapses) as on a PC
    ...(cloud ? { DESKTOP_LICENCE_FILE: cloud.licenceFile } : {}),
  });
  const serverJs = path.join(serverDir, "app", "server.js");
  createRequire(serverJs)(serverJs);

  const db = await openDatabase(path.join(dataDir, "pg"));
  const tDb = since();
  // If the database engine itself dies there is nothing to serve: leave, so the Android app starts a fresh process
  // (the database recovers from its log when it is opened again).
  const bridge = new PgBridge(db, { path: socket, log, onFatal: (why) => { console.error(`tablet host: the database engine stopped (${why})`); process.exit(1); } });
  await bridge.listen();

  // The schema step only when this build is newer than the database (a PC runs it on every start; here it is a
  // second of a slow tablet's start-up, so it is skipped when there is nothing to do).
  const migrations = path.join(serverDir, "drizzle");
  const mine = (JSON.parse(fs.readFileSync(path.join(migrations, "meta", "_journal.json"), "utf8")) as { entries: unknown[] }).entries.length;
  const theirs = await appliedMigrations(db);
  if (theirs > mine) { console.error(`tablet host: the data is from a newer version of the app (${theirs} > ${mine}) — update the app`); process.exit(3); }
  if (theirs < mine) {
    log(`updating the database: ${theirs} → ${mine}`);
    // Hundreds of small commits: flushing each one makes a tablet's first start very slow. A power cut here can at
    // worst lose the last few steps (never damage the data — the log is still written in order), and they are simply
    // applied again at the next start. PGlite is one session, so this setting covers the schema tool's connection.
    await db.exec("set synchronous_commit = off");
    try { await bootSchema(url, migrations, node ?? undefined); } finally { await db.exec("set synchronous_commit = on; checkpoint"); }
  }
  // the tablet's bill series (S1, S2 …) from its licence — before anything is billed; rows made before activation take it
  if (node) { const c = connect(url); try { await setNode(c, node); } finally { await c.end(); } }
  const tSchema = since();

  let stopping = false;
  const timers: NodeJS.Timeout[] = [];
  const onStop: Array<() => void> = [];
  const stop = async (why: string) => {
    if (stopping) return;
    stopping = true;
    log(`stopping (${why})`);
    for (const t of timers) clearInterval(t);
    for (const f of onStop) f();
    const force = setTimeout(() => process.exit(1), 15_000); // never hang on the way out
    try { await bridge.close(); await db.exec("checkpoint"); await db.close(); } catch (e) { log(`stop: ${(e as Error)?.message ?? e}`); }
    unlock();
    clearTimeout(force);
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
  if (process.env.TABLET_PARENT_PIPE === "1") {
    process.stdin.on("end", () => void stop("the app closed"));
    process.stdin.on("error", () => void stop("the app closed"));
    process.stdin.resume();
  }

  const base = `http://127.0.0.1:${port}`;
  let health = "";
  for (let i = 0; i < 1500 && !health; i++) {
    try { const r = await fetch(`${base}/api/health`); if (r.ok) health = await r.text(); } catch { /* not up yet */ }
    if (!health) await new Promise((r) => setTimeout(r, 20));
  }
  if (!health) { console.error("tablet host: the app server did not answer within 30 s"); process.exit(1); }

  // the light job runner — what the cloud's cron worker does online, and the desktop shell does on a PC
  timers.push(setInterval(() => void fetch(`${base}/api/cron`, { method: "POST", headers: { Authorization: `Bearer ${secrets.job}` } }).catch(() => {}), 5 * 60_000));
  // kitchen tickets for network printers, as the desktop shell does for a PC (desktop/src/print-agent.ts); Bluetooth
  // printers are printed by the app itself (components/print/BluetoothPrinting.tsx)
  let printing = false;
  timers.push(setInterval(() => {
    if (printing) return;
    printing = true;
    void fetch(`${base}/api/print/run`, { method: "POST", headers: { Authorization: `Bearer ${secrets.job}` } }).catch(() => {}).finally(() => { printing = false; });
  }, 2_000));

  // the website: licence renewal now and every 6 h; on a sync plan, the business comes down before the app is shown
  let downloaded = 0;
  if (cloud) {
    const version = process.env.TABLET_APP_VERSION ?? "0";
    void renew(cloud, version, log);
    timers.push(setInterval(() => void renew(cloud, version, log), 6 * 3600_000));
    if (cloud.syncs) {
      const progress = (step: string, extra?: { ownData?: boolean }) => console.log(JSON.stringify({ progress: step, ...extra }));
      const sync = cloudSync({ base, jobSecret: secrets.job, appUrl: cloud.appUrl!, token: cloud.token!, progress, log });
      // only the first start waits for the website: once the business is here, a start with no internet opens at once
      if (!(await downloadedBefore(url))) {
        progress("Getting your business from the website…");
        downloaded = await sync.download();
      }
      sync.start();
      onStop.push(sync.stop);
    }
  }

  console.log(JSON.stringify({ ready: true, port, ms: since(), dbOpenMs: tDb, schemaMs: tSchema - tDb, migrations: mine, updated: theirs < mine, flushes: flushCount(), rssMb: Math.round(process.memoryUsage().rss / 1048576),
    business: cloud?.licence?.business ?? null, node, sync: !!cloud?.syncs, downloaded }));
}

main().catch((e) => { console.error("tablet host failed:", e); process.exit(1); });
