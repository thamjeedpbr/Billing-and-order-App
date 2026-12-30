import { readFileSync } from "node:fs";

/**
 * pnpm db:restore:platform <file> — put a platform backup (docs/31 §A5) into an empty database.
 *   RESTORE_DATABASE_URL   the new, empty database (direct / session address)
 *   BACKUP_PASSPHRASE      the platform backup's passphrase, when the file is encrypted
 * Needs no other setting: it is for the day the main database is gone.
 */
async function main() {
  const file = process.argv[2];
  const url = process.env.RESTORE_DATABASE_URL;
  if (!file || !url) throw new Error("Usage: RESTORE_DATABASE_URL=… BACKUP_PASSPHRASE=… pnpm db:restore:platform <file>");
  const { decryptBackup, isEncryptedBackup } = await import("../src/lib/files/backup-format");
  const { restoreDatabase } = await import("../src/lib/files/platform-dump");
  let data: Uint8Array = new Uint8Array(readFileSync(file));
  if (isEncryptedBackup(data)) {
    const pass = process.env.BACKUP_PASSPHRASE;
    if (!pass) throw new Error("This backup is encrypted: set BACKUP_PASSPHRASE");
    data = await decryptBackup(data, pass);
  }
  const r = await restoreDatabase(data, url);
  console.log(`Restored ${r.rows} rows in ${r.tables} tables${r.skipped.length ? ` (not restored: ${r.skipped.join(", ")})` : ""}.`);
  console.log("Start the app with this database and the SAME DB_CRED_KEY as before, or saved passwords and database addresses can't be read.");
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
