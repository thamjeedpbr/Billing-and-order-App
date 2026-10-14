import { app } from "electron";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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

export async function startPostgres(port: number, password: string) {
  mkdirSync(path.dirname(logFile()), { recursive: true });
  if (!existsSync(path.join(dataDir(), "PG_VERSION"))) {
    const pw = path.join(app.getPath("userData"), ".pw");
    writeFileSync(pw, password, { mode: 0o600 });
    try {
      await run(pgBin("initdb"), ["-D", dataDir(), "-U", "postgres", "--auth=scram-sha-256", `--pwfile=${pw}`, "-E", "UTF8", "--locale=C"]);
    } finally { rmSync(pw, { force: true }); }
  }
  const opts = [`-p ${port}`, "-c listen_addresses=127.0.0.1", ...(win ? [] : ["-c unix_socket_directories=''"])].join(" ");
  await run(pgBin("pg_ctl"), ["-D", dataDir(), "-l", logFile(), "-w", "-t", "60", "-o", opts, "start"]);
  return `postgres://postgres:${encodeURIComponent(password)}@127.0.0.1:${port}/postgres`;
}

export async function stopPostgres() {
  if (!existsSync(path.join(dataDir(), "postmaster.pid"))) return;
  try { await run(pgBin("pg_ctl"), ["-D", dataDir(), "-m", "fast", "-w", "-t", "30", "stop"]); } catch { /* already stopped */ }
}
