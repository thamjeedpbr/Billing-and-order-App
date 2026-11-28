import "server-only";
import { resolveStorage, ownerOfKey } from "./config";

/**
 * File storage (docs/12 §6b). Buckets: products, attachments, exports, statements. The store is picked per file from its
 * key's owner (`<business_id>/…`): the business's own store (Settings › Storage), else the platform default (Super admin ›
 * Storage), else the server's own Supabase Storage. The server uploads; clients get short-lived signed links.
 * While a change of store is being copied, files not yet across are read from the store before it.
 */
export type Bucket = "products" | "attachments" | "exports" | "statements";

/** Desktop app: files live in the install's data folder and are served by /api/files with a signed, expiring link. */
const desktop = () => process.env.APP_RUNTIME === "desktop";
const local = () => import("@/lib/desktop/files");

/** Key convention: <business_id>/<entity>/<id>/<filename> so per-tenant stores, policies and cleanup are trivial. */
export async function uploadFile(bucket: Bucket, key: string, body: Blob | ArrayBuffer | Uint8Array, contentType: string) {
  if (desktop()) return (await local()).saveLocal(bucket, key, body);
  await (await resolveStorage(ownerOfKey(key))).store.put(bucket, key, body, contentType);
  return key;
}

/** `download`: the link saves the file under that name (the desktop app's local link always opens it). */
export async function signedUrl(bucket: Bucket, key: string, expiresInSeconds = 3600, download?: string) {
  if (desktop()) return (await local()).localUrl(bucket, key, expiresInSeconds);
  const r = await resolveStorage(ownerOfKey(key));
  // mid-move: a file not yet copied is still in the store before (one existence check, only while a copy is pending)
  if (r.fallbacks.length && !(await r.store.has(bucket, key).catch(() => true))) {
    for (const f of r.fallbacks) if (await f.has(bucket, key).catch(() => false)) { const u = await f.sign(bucket, key, expiresInSeconds, download); if (u) return u; }
  }
  const url = await r.store.sign(bucket, key, expiresInSeconds, download);
  if (!url) throw new Error("sign failed: file not found");
  return url;
}

export async function deleteFile(bucket: Bucket, key: string) {
  if (desktop()) return (await local()).deleteLocal(bucket, key);
  const r = await resolveStorage(ownerOfKey(key));
  await r.store.del(bucket, key);
  // so a pending copy can't bring it back
  for (const f of r.fallbacks) await f.del(bucket, key).catch(() => {});
}

/** The file's bytes and type (the Store API serves the online store's pictures this way, docs/27); null = not there. */
export async function readFile(bucket: Bucket, key: string): Promise<{ body: ArrayBuffer; contentType: string } | null> {
  if (desktop()) return null;
  const r = await resolveStorage(ownerOfKey(key));
  const got = await r.store.get(bucket, key).catch(() => null);
  if (got) return got;
  for (const f of r.fallbacks) { const g = await f.get(bucket, key).catch(() => null); if (g) return g; }
  return null;
}
