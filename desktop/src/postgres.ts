import { app } from "electron";
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

/**
 * The local database (docs/18 §B2): PostgreSQL 17 from @embedded-postgres/<platform>, a data folder in app-data, a
 * per-install password, listening on 127.0.0.1 only. Started with pg_ctl and stopped with a fast shutdown on quit.
 */
const run = promisify(execFile);
const win = process.platform === "win32";
const exe = (name: string) => (win ? `${name}.exe` : name);

function binDir(): string {
  const pkg = `@embedded-postgres/${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`;
  // resolved from the package; inside a packaged app the binaries are unpacked next to app.asar
  // the package's entry is dist/index.js; the binaries are in native/bin beside it
  const dir = path.join(path.dirname(require.resolve(pkg)), "..", "native", "bin");
  return dir.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}
export const pgBin = (name: string) => path.join(binDir(), exe(name));

export const dataDir = () => path.join(app.getPath("userData"), "pgdata");
const logFile = () => path.join(app.getPath("userData"), "logs", "postgres.log");

/** The last lines of postgres.log — why the database would not start (port in use, folder locked, …). */
function logTail(lines = 6): string {
  try { return readFileSync(logFile(), "utf8").trim().split(/\r?\n/).slice(-lines).join(" | "); } catch { return ""; }
}

/**
 * pg_ctl, waited on by its *exit*. Not execFile: that waits for stdout/stderr to close, and on Windows the server pg_ctl
 * starts inherits those pipe handles (pg_ctl creates it with handle inheritance on), so they never close while the
 * database runs and "Starting the database…" spun for ever. With no pipes there is nothing to inherit; pg_ctl's own
 * messages go to postgres.log via -l, and `-t` bounds how long it waits. A watchdog covers a pg_ctl that never exits.
 */
function pgCtl(args: string[], waitSeconds: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(pgBin("pg_ctl"), args, { stdio: "ignore", windowsHide: true });
    const watchdog = setTimeout(() => { child.kill(); reject(new Error(`the database did not answer within ${waitSeconds + 15} s`)); }, (waitSeconds + 15) * 1000);
    child.once("error", (e) => { clearTimeout(watchdog); reject(e); });
    child.once("exit", (code) => {
      clearTimeout(watchdog);
      if (code === 0) return resolve();
      const why = logTail();
      reject(new Error(`the database could not start (pg_ctl ${args.at(-1)} exit ${code})${why ? ` — ${why}` : ""} — see logs/postgres.log`));
    });
  });
}

/**
 * Windows: PostgreSQL needs VCRUNTIME140.dll, and its ICU library (icuuc) needs MSVCP140.dll — both shipped beside it by
 * the release build (desktop-release.yml), else from the Visual C++ Redistributable.
 */
function checkWindowsRuntime() {
  if (!win) return;
  const sys = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  if (["vcruntime140.dll", "msvcp140.dll"].every((dll) => existsSync(path.join(binDir(), dll)) || existsSync(path.join(sys, dll)))) return;
  throw new Error("this PC is missing the Microsoft Visual C++ runtime the database needs — install \"Microsoft Visual C++ Redistributable (x64)\" from microsoft.com (aka.ms/vs/17/release/vc_redist.x64.exe), then open the app again");
}

/** A company's own database on the same server (docs/39): the "postgres" database's address with another name. */
export function companyDatabaseUrl(serverUrl: string, name: string) {
  const u = new URL(serverUrl);
  u.pathname = `/${name}`;
  return u.toString();
}

export async function startPostgres(port: number, password: string) {
  checkWindowsRuntime();
  mkdirSync(path.dirname(logFile()), { recursive: true });
  if (!existsSync(path.join(dataDir(), "PG_VERSION"))) {
    const pw = path.join(app.getPath("userData"), ".pw");
    writeFileSync(pw, password, { mode: 0o600 });
    try {
      await run(pgBin("initdb"), ["-D", dataDir(), "-U", "postgres", "--auth=scram-sha-256", `--pwfile=${pw}`, "-E", "UTF8", "--locale=C"], { timeout: 180_000, windowsHide: true });
    } finally { rmSync(pw, { force: true }); }
  }
  const opts = [`-p ${port}`, "-c listen_addresses=127.0.0.1", ...(win ? [] : ["-c unix_socket_directories=''"])].join(" ");
  await pgCtl(["-D", dataDir(), "-l", logFile(), "-w", "-t", "60", "-o", opts, "start"], 60);
  return `postgres://postgres:${encodeURIComponent(password)}@127.0.0.1:${port}/postgres`;
}

/**
 * Hard stop (File › Force stop and quit, or a quit that hangs): an immediate shutdown — no waiting for connections;
 * PostgreSQL replays its log on the next start, so nothing saved is lost — and if even that does not answer, the
 * server process from postmaster.pid is killed.
 */
export async function killPostgres() {
  const pidFile = path.join(dataDir(), "postmaster.pid");
  if (!existsSync(pidFile)) return;
  try { await pgCtl(["-D", dataDir(), "-m", "immediate", "-w", "-t", "10", "stop"], 10); return; } catch { /* not answering */ }
  const pid = Number(readFileSync(pidFile, "utf8").split(/\r?\n/)[0]);
  if (!pid) return;
  if (win) await run("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }).catch(() => {});
  else try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
}

export async function stopPostgres() {
  if (!existsSync(path.join(dataDir(), "postmaster.pid"))) return;
  try { await pgCtl(["-D", dataDir(), "-m", "fast", "-w", "-t", "30", "stop"], 30); } catch { /* already stopped */ }
}
