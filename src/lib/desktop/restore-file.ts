import "server-only";
import { AppError } from "@/lib/errors";
import { isEncryptedBackup } from "@/lib/files/backup-format";

/**
 * docs/38 §14 — a backup fetched from Google Drive or another place, put where the desktop shell takes it from
 * (desktop/src/backup.ts restoreDir: the company's data folder › restore). One at a time; the shell empties the folder.
 */
export async function saveForRestore(name: string, data: Uint8Array): Promise<string> {
  const root = process.env.DESKTOP_DATA_DIR;
  if (!root) throw new AppError("Only in the desktop app");
  if (!isEncryptedBackup(data) && !(data[0] === 0x1f && data[1] === 0x8b)) throw new AppError("That file isn't a Quikpair backup");
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const dir = path.join(/*turbopackIgnore: true*/ root, "restore");
  await fs.rm(/*turbopackIgnore: true*/ dir, { recursive: true, force: true });
  await fs.mkdir(/*turbopackIgnore: true*/ dir, { recursive: true, mode: 0o700 });
  const file = path.join(/*turbopackIgnore: true*/ dir, name.replace(/[^\w.-]+/g, "_").replace(/^\.+/, "").slice(0, 120) || "backup.backup.gz");
  await fs.writeFile(/*turbopackIgnore: true*/ file, data, { mode: 0o600 });
  return file;
}
