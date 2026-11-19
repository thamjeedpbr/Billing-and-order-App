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
 *   DESKTOP_NODE, DESKTOP_APP_URL, DESKTOP_DEVICE_TOKEN, DESKTOP_LICENCE_FILE, LICENCE_PUBLIC_KEY,
 *   DESKTOP_MACHINE_HASH   passed through to the app server exactly as on a PC
 *
 * Prints one JSON line when the app can be shown: {"ready":true,"port":…,"ms":…}. Exit codes: 2 bad environment,
 * 3 the data is from a newer app, 5 another host already runs on this data, 1 anything else.
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { appliedMigrations, flushCount, openDatabase } from "./database";
import { PgBridge } from "./bridge";
import { bootSchema } from "../scripts/boot-schema";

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

  // The app server starts at once — it needs the database only when the first request arrives.
  Object.assign(process.env, {
    NODE_ENV: "production", APP_RUNTIME: "desktop", PORT: String(port), HOSTNAME: host,
    DATABASE_URL: url, DESKTOP_DB_SOCKET: socket, APP_SECRET: secrets.app, JOB_RUNNER_SECRET: secrets.job,
    DESKTOP_DATA_DIR: path.join(dataDir, "files"), NEXT_TELEMETRY_DISABLED: "1",
    NEXT_MANUAL_SIG_HANDLE: "true", // this program stops the server itself, after the database is safely closed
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
    try { await bootSchema(url, migrations); } finally { await db.exec("set synchronous_commit = on; checkpoint"); }
  }
  const tSchema = since();

  let stopping = false;
  const timers: NodeJS.Timeout[] = [];
  const stop = async (why: string) => {
    if (stopping) return;
    stopping = true;
    log(`stopping (${why})`);
    for (const t of timers) clearInterval(t);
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

  console.log(JSON.stringify({ ready: true, port, ms: since(), dbOpenMs: tDb, schemaMs: tSchema - tDb, migrations: mine, updated: theirs < mine, flushes: flushCount(), rssMb: Math.round(process.memoryUsage().rss / 1048576) }));
}

main().catch((e) => { console.error("tablet host failed:", e); process.exit(1); });
