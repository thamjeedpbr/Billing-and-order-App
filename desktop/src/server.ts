import { app } from "electron";
import { dataDir } from "./companies";
import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import net from "node:net";
import path from "node:path";

/**
 * The app server (docs/18 §B2): the Next.js standalone build in desktop/server/app, run by Electron's own Node
 * (ELECTRON_RUN_AS_NODE). boot.cjs brings the database schema up to date first. Only the variables passed here reach
 * the server — there is no .env in the build.
 */
export const serverDir = () => (app.isPackaged ? path.join(process.resourcesPath, "server") : path.join(app.getAppPath(), "server"));
const logs = () => { const d = path.join(app.getPath("userData"), "logs"); mkdirSync(d, { recursive: true }); return d; };

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const a = s.address(); s.close(() => resolve(typeof a === "object" && a ? a.port : 0)); });
  });
}

/** The OS variables a Node process needs (Windows: SystemRoot for crypto / DNS) — nothing else of this user's env. */
const OS_ENV = ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "windir", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "LANG", "TZ"];
const osEnv = () => Object.fromEntries(OS_ENV.filter((k) => process.env[k] != null).map((k) => [k, process.env[k]!]));

function node(script: string, args: string[], env: Record<string, string>, log: string): ChildProcess {
  const out = createWriteStream(path.join(logs(), log), { flags: "a" });
  const child = spawn(process.execPath, [script, ...args], { cwd: path.dirname(script), env: { ...osEnv(), ...env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  child.stdout?.pipe(out); child.stderr?.pipe(out);
  return child;
}

/** boot.cjs: no args = bring the schema up to date; `backup <file>` / `restore <file>` (scripts/desktop-boot.ts). */
export function runBoot(databaseUrl: string, args: string[] = [], env: Record<string, string> = {}, timeoutMs?: number, onLine?: (line: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const c = node(path.join(serverDir(), "boot.cjs"), args, { DATABASE_URL: databaseUrl, DESKTOP_MIGRATIONS_DIR: path.join(serverDir(), "drizzle"), ...env }, "boot.log");
    if (onLine) { let rest = ""; c.stdout?.on("data", (b: Buffer) => { const lines = (rest + b.toString()).split("\n"); rest = lines.pop() ?? ""; for (const l of lines) onLine(l); }); }
    // a step that never ends shows an error instead of a spinner for ever
    const timer = timeoutMs ? setTimeout(() => { c.kill(); reject(new Error(`${args[0] ?? "database setup"} did not finish within ${Math.round(timeoutMs / 60_000)} min — see logs/boot.log`)); }, timeoutMs) : null;
    c.once("exit", (code) => {
      if (timer) clearTimeout(timer);
      if (code === 0) resolve();
      else if (args[0] === "direct" && code === 3) reject(new Error("this app is older than your business's database — update it (Help › Check for updates, or the download page), then open it again"));
      else if (args[0] === "direct" && code === 1) reject(new Error("can't reach your business's database — check the internet connection, then Try again (details: logs/boot.log)"));
      else if (args[0] === "direct" && code === 4) reject(new Error("your business's database needs an update this PC can't do — ask us to update it (it takes a minute), then try again"));
      else if (args[0] === "unlock" && code === 5) reject(new Error("Wrong passphrase, or the file is damaged"));
      else reject(new Error(`${args[0] ?? "database setup"} failed (code ${code}) — see logs/boot.log`));
    });
  });
}
/** Bring the local database up to date and set its sync node (the licence series). The first start builds every table. */
export const bootDatabase = (databaseUrl: string, nodeCode: string) => runBoot(databaseUrl, [], { DESKTOP_NODE: nodeCode }, 10 * 60_000);

/** docs/39: make a company's own database (co_c<digits>) on this PC's PostgreSQL if it isn't there yet. */
export const createCompanyDatabase = (serverUrl: string, name: string) => runBoot(serverUrl, ["createdb", name], {}, 60_000);

/** Setup D: check the shared database's version (and update it if this app is newer and allowed) — never changes it for this PC. */
export const bootDirectDatabase = (databaseUrl: string) => runBoot(databaseUrl, ["direct"], {}, 5 * 60_000);

export type ServerEnv = { databaseUrl: string; appSecret: string; jobSecret: string;
  /** DB_CRED_KEY: encrypts a ZATCA device's private key and CSID secrets in this PC's database (secrets.ts) */
  credKey: string; host: string; port: number; appUrl?: string;
  /** setup D: the database is the business's own, shared with its other PCs and the website (docs/24 §2) */
  direct?: boolean;
  /** this PC's device token: the app server shows it to the website for a user's first sign-in here (lib/desktop/login.ts) */
  deviceToken?: string | null;
  /** the licence the app server enforces (docs/19 §6); absent only in development with DESKTOP_NO_LICENCE */
  licence?: { file: string; publicKey: string; machine: string };
  /** the Google OAuth client for backups to Google Drive (config.ts gdriveClient; docs/38 §5c) */
  gdrive?: { id: string; secret: string } | null };
let child: ChildProcess | null = null;
let crashed: ((code: number | null) => void) | null = null;
/** Called when the running app server exits without stopServer() / killServer() having asked it to. */
export function onServerCrash(fn: (code: number | null) => void) { crashed = fn; }

export async function startServer(e: ServerEnv): Promise<string> {
  // entry.cjs stamps each request with its real address, then runs server.js (docs/18 §7h); older bundles have none
  const entry = path.join(serverDir(), "app", "entry.cjs");
  const started = child = node(existsSync(entry) ? entry : path.join(serverDir(), "app", "server.js"), [], {
    NODE_ENV: "production", APP_RUNTIME: "desktop", PORT: String(e.port), HOSTNAME: e.host,
    DATABASE_URL: e.databaseUrl, APP_SECRET: e.appSecret, JOB_RUNNER_SECRET: e.jobSecret, DB_CRED_KEY: e.credKey,
    DESKTOP_DATA_DIR: dataDir(), NEXT_TELEMETRY_DISABLED: "1", // the open company's folder: its files, licence clock, hub status (docs/39)
    // the website (cloud sync, docs/18 §B3): a synced PC checks a website user's first sign-in there
    ...(e.appUrl ? { DESKTOP_APP_URL: e.appUrl } : {}),
    ...(e.direct ? { DESKTOP_SETUP: "direct" } : {}),
    ...(e.deviceToken ? { DESKTOP_DEVICE_TOKEN: e.deviceToken } : {}),
    ...(e.gdrive ? { GDRIVE_CLIENT_ID: e.gdrive.id, GDRIVE_CLIENT_SECRET: e.gdrive.secret } : {}),
    ...(e.licence ? { DESKTOP_LICENCE_FILE: e.licence.file, LICENCE_PUBLIC_KEY: e.licence.publicKey, DESKTOP_MACHINE_HASH: e.licence.machine } : {}),
  }, "server.log");
  const url = `http://127.0.0.1:${e.port}`;
  for (let i = 0; i < 120; i++) {
    if (child.exitCode != null) throw new Error("the app server stopped — see logs/server.log");
    try {
      if ((await fetch(`${url}/api/health`)).ok) {
        // from here on an exit is a crash, unless stopServer / killServer cleared `child` first
        started.once("exit", (code) => { if (child === started) { child = null; crashed?.(code); } });
        return url;
      }
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("the app server did not start within 60 s — see logs/server.log");
}

/** Hard stop: end the app server now, no grace period. */
export function killServer() {
  const c = child; child = null;
  if (c && c.exitCode == null) c.kill("SIGKILL");
}

export function stopServer(): Promise<void> {
  const c = child; child = null;
  if (!c || c.exitCode != null) return Promise.resolve();
  return new Promise((resolve) => { c.once("exit", () => resolve()); c.kill(); setTimeout(() => { if (c.exitCode == null) c.kill("SIGKILL"); resolve(); }, 5000); });
}
