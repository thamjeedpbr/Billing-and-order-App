import { app } from "electron";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { runBoot } from "./server";

/**
 * Daily backup of the local database (docs/18 §B2): `boot.cjs backup` — a consistent snapshot of every table, gzipped
 * (the bundled PostgreSQL has no pg_dump) — to the chosen folder (app-data/backups by default); the newest 14 kept.
 * `boot.cjs restore` loads one back (File › Restore from backup).
 */
export const defaultBackupDir = () => path.join(app.getPath("userData"), "backups");
const KEEP = 14;

export async function backupNow(dir: string, databaseUrl: string): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 16);
  const file = path.join(dir, `billing-${stamp}.backup.gz`);
  try { await runBoot(databaseUrl, ["backup", file]); }
  catch (e) { rmSync(`${file}.part`, { force: true }); throw e; } // a failed backup leaves nothing behind
  const old = readdirSync(dir).filter((f) => /^billing-.*\.backup\.gz$/.test(f)).sort().reverse().slice(KEEP);
  for (const f of old) rmSync(path.join(dir, f), { force: true });
  return file;
}

export const restoreFrom = (file: string, databaseUrl: string) => runBoot(databaseUrl, ["restore", file]);
