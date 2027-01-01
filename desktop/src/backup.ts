import { app } from "electron";
import { closeSync, mkdirSync, openSync, readdirSync, readSync, rmSync } from "node:fs";
import path from "node:path";
import { dataDir } from "./companies";
import { runBoot } from "./server";

/**
 * Daily backup of the local database (docs/18 §B2): `boot.cjs backup` — a consistent snapshot of every table, gzipped
 * (the bundled PostgreSQL has no pg_dump) — to the chosen folder (app-data/backups by default); the newest 14 kept.
 * `boot.cjs restore` loads one back (File › Restore from backup).
 */
export const defaultBackupDir = () => path.join(dataDir(), "backups"); // the open company's (docs/39)
const KEEP = 14;

/**
 * `keep`: a backup that must survive the clean-up — the one about to be restored (it may be the oldest of the 14).
 * `onProgress`: an estimated 0–99 % while the tables are copied (the boot script's `progress <pct>` lines).
 */
export async function backupNow(dir: string, databaseUrl: string, keep?: string, onProgress?: (pct: number) => void): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 16);
  const file = path.join(dir, `billing-${stamp}.backup.gz`);
  const onLine = onProgress && ((l: string) => { const m = /^progress (\d+)$/.exec(l.trim()); if (m) onProgress(Number(m[1])); });
  try { await runBoot(databaseUrl, ["backup", file], {}, undefined, onLine); }
  catch (e) { rmSync(`${file}.part`, { force: true }); throw e; } // a failed backup leaves nothing behind
  const kept = keep ? path.resolve(keep) : null;
  const old = readdirSync(dir).filter((f) => /^billing-.*\.backup\.gz$/.test(f)).sort().reverse().slice(KEEP);
  for (const f of old) if (path.resolve(dir, f) !== kept) rmSync(path.join(dir, f), { force: true });
  return file;
}

export const restoreFrom = (file: string, databaseUrl: string) => runBoot(databaseUrl, ["restore", file]);

/** Where a copy fetched to be restored waits, and where a locked one is opened (docs/38 §14); emptied afterwards. */
export const restoreDir = () => path.join(dataDir(), "restore");
export const clearRestoreDir = () => { try { rmSync(restoreDir(), { recursive: true, force: true }); } catch (e) { console.error("restore folder not emptied", e); } };

/** Locked with a passphrase (src/lib/files/backup-format.ts)? */
export function isLocked(file: string): boolean {
  const fd = openSync(file, "r");
  try { const b = Buffer.alloc(6); return readSync(fd, b, 0, 6, 0) === 6 && b.toString("latin1") === "QPBK1\n"; } finally { closeSync(fd); }
}
/** Open a locked backup into the restore folder. Throws "Wrong passphrase…". The passphrase is never on a command line. */
export async function unlockBackup(file: string, passphrase: string): Promise<string> {
  mkdirSync(restoreDir(), { recursive: true, mode: 0o700 });
  const to = path.join(restoreDir(), "unlocked.backup.gz");
  await runBoot("", ["unlock", file, to], { BACKUP_PASSPHRASE: passphrase });
  return to;
}
