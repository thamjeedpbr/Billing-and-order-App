import "server-only";
import { eq } from "drizzle-orm";
import { getControlDb, schema as s } from "@/lib/db/client";
import { open } from "@/lib/db/secret-box";
import { makeStore, type S3Config } from "./drivers";
import { deleteFile, readFile, signedUrl, uploadFile } from "./storage";
import { STORAGE_PRESETS } from "./presets";

/**
 * docs/31 §A2 — where a business's backups go. `primary`: the business's file store (no row, or mode 'files' — the
 * behaviour before docs/31) or a store of its own (mode 's3'). `secondary`: an optional second copy, always a store of
 * its own. Each destination has a `ref` naming the store, kept on every run (backup_runs.target_ref): a run whose ref
 * isn't the destination's current one is in a store that has since been replaced, and is neither read nor deleted.
 */
export const SLOTS = ["primary", "secondary"] as const;
export type Slot = (typeof SLOTS)[number];
export type TargetRow = typeof s.backupTargets.$inferSelect;

export type BackupDest = {
  slot: Slot;
  mode: "files" | "s3";
  ref: string;
  /** for screens: "Business's file store" / "Cloudflare R2 · bucket/folder" */
  label: string;
  passphrase: string | null;
  put(key: string, data: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  /** a short-lived download link (only for copies that aren't encrypted) */
  sign(key: string, seconds: number): Promise<string>;
  del(key: string): Promise<void>;
};

/** The name of a backup file inside a destination. */
export const backupKey = (bid: number, startedAt: Date) => `${bid}/backups/business-${bid}-${startedAt.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 13)}.backup.gz`;

/** The folder in the bucket: the S3 driver keeps each logical bucket as a folder, so the prefix is that folder. */
export const folderOf = (prefix: string | null | undefined) => (prefix ?? "").trim().replace(/^\/+|\/+$/g, "") || "quikpair-backups";

export function refOf(row: Pick<TargetRow, "mode" | "endpoint" | "bucket" | "prefix"> | undefined): string {
  if (!row || row.mode === "files") return "files";
  let host = row.endpoint ?? "";
  try { host = new URL(host).host; } catch { /* keep as typed */ }
  return `s3:${host}/${row.bucket ?? ""}/${folderOf(row.prefix)}`;
}

export const presetLabel = (k: string | null | undefined) => STORAGE_PRESETS.find((p) => p.key === k)?.label ?? "S3-compatible store";

export async function s3OfRow(row: TargetRow): Promise<S3Config> {
  return { endpoint: row.endpoint ?? "", region: row.region ?? "auto", bucket: row.bucket ?? "", accessKeyId: row.accessKeyId ?? "", secret: row.secretSealed ? await open(row.secretSealed) : "", pathStyle: row.pathStyle };
}

export async function targetRows(bid: number): Promise<TargetRow[]> {
  return (await getControlDb()).select().from(s.backupTargets).where(eq(s.backupTargets.businessId, bid));
}

const toBytes = (b: ArrayBuffer) => new Uint8Array(b);

/** A destination from its row; no row for primary = the business's file store. */
export async function destOf(bid: number, slot: Slot, row: TargetRow | undefined): Promise<BackupDest> {
  const passphrase = row?.passphraseSealed ? await open(row.passphraseSealed) : null;
  if (!row || row.mode === "files") {
    return {
      slot, mode: "files", ref: "files", label: "The business's file store", passphrase,
      put: async (key, data) => { await uploadFile("exports", key, data, "application/gzip"); },
      get: async (key) => { const f = await readFile("exports", key); return f ? toBytes(f.body) : null; },
      sign: (key, seconds) => signedUrl("exports", key, seconds),
      del: (key) => deleteFile("exports", key),
    };
  }
  const store = makeStore({ kind: "s3", ...(await s3OfRow(row)) });
  const folder = folderOf(row.prefix);
  return {
    slot, mode: "s3", ref: refOf(row), label: `${presetLabel(row.preset)} · ${row.bucket}/${folder}`, passphrase,
    put: (key, data) => store.put(folder, key, data, "application/octet-stream"),
    get: async (key) => { const f = await store.get(folder, key); return f ? toBytes(f.body) : null; },
    sign: async (key, seconds) => { const u = await store.sign(folder, key, seconds); if (!u) throw new Error("sign failed"); return u; },
    del: (key) => store.del(folder, key),
  };
}

/** Where a backup made now goes: primary, then the second copy if there is one. */
export async function backupDestinations(bid: number): Promise<BackupDest[]> {
  const rows = await targetRows(bid);
  const out = [await destOf(bid, "primary", rows.find((r) => r.slot === "primary"))];
  const second = rows.find((r) => r.slot === "secondary");
  if (second) out.push(await destOf(bid, "secondary", second));
  return out;
}

/** The destination a run was saved in, if that store is still the one in use there. */
export async function destOfRun(run: { businessId: number; target: string; targetRef: string | null }): Promise<BackupDest | null> {
  const slot: Slot = run.target === "secondary" ? "secondary" : "primary";
  const rows = await targetRows(run.businessId);
  const row = rows.find((r) => r.slot === slot);
  if (slot === "secondary" && !row) return null;
  // runs from before docs/31 have no ref: they were made in the file store
  if ((run.targetRef ?? "files") !== refOf(row)) return null;
  return destOf(run.businessId, slot, row);
}

const clean = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/(X-Amz-[A-Za-z]+=)[^&\s]+/g, "$1…").slice(0, 300);

/** Write, read back and delete a small file in the backup folder. Throws with the step that failed. */
export async function checkBackupStore(bid: number, c: S3Config, prefix: string | null | undefined): Promise<void> {
  const store = makeStore({ kind: "s3", ...c });
  const folder = folderOf(prefix);
  const key = `${bid}/.backup-check/${crypto.randomUUID()}.txt`;
  const text = `Quikpair backup check ${new Date().toISOString()}`;
  const step = async <T>(what: string, fn: () => Promise<T>) => { try { return await fn(); } catch (e) { throw new Error(`${what}: ${clean(e)}`); } };
  await step("Couldn't save a test file", () => store.put(folder, key, new TextEncoder().encode(text), "text/plain"));
  const back = await step("Couldn't read the test file back", () => store.get(folder, key));
  if (!back || new TextDecoder().decode(back.body) !== text) throw new Error("The test file came back different — check the bucket and address");
  await step("Couldn't delete the test file (the key needs Delete permission)", () => store.del(folder, key));
}

/** A passphrase to suggest: 6 groups of 4 letters and digits (about 124 bits). */
export function makePassphrase(): string {
  const abc = "abcdefghjkmnpqrstuvwxyz23456789";
  const r = crypto.getRandomValues(new Uint8Array(24));
  return [...r].map((b) => abc[b % abc.length]).join("").match(/.{4}/g)!.join("-");
}
