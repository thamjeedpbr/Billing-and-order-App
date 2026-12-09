import { app } from "electron";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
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
