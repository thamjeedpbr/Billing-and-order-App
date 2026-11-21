import "server-only";
import { createClient } from "@supabase/supabase-js";

/**
 * File storage = Supabase Storage (decided 2026-09-14; 1 GB free tier is enough for Phase 1–3).
 * Buckets (private): products, attachments, exports, statements. Create once: see supabase/config.md.
 * Access pattern: server uploads with the service role; clients get short-lived signed URLs.
 * Swap to R2 later by re-implementing these three functions only.
 */
export type Bucket = "products" | "attachments" | "exports" | "statements";

function admin() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
}

/** Desktop app: files live in the install's data folder and are served by /api/files with a signed, expiring link. */
const desktop = () => process.env.APP_RUNTIME === "desktop";
const local = () => import("@/lib/desktop/files");

/** Key convention: <business_id>/<entity>/<id>/<filename> so per-tenant policies and cleanup are trivial. */
export async function uploadFile(bucket: Bucket, key: string, body: Blob | ArrayBuffer | Uint8Array, contentType: string) {
  if (desktop()) return (await local()).saveLocal(bucket, key, body);
  const { error } = await admin().storage.from(bucket).upload(key, body, { contentType, upsert: true });
  if (error) throw new Error(`upload failed: ${error.message}`);
  return key;
}

export async function signedUrl(bucket: Bucket, key: string, expiresInSeconds = 3600) {
  if (desktop()) return (await local()).localUrl(bucket, key, expiresInSeconds);
  const { data, error } = await admin().storage.from(bucket).createSignedUrl(key, expiresInSeconds);
  if (error || !data) throw new Error(`sign failed: ${error?.message}`);
  return data.signedUrl;
}

export async function deleteFile(bucket: Bucket, key: string) {
  if (desktop()) return (await local()).deleteLocal(bucket, key);
  const { error } = await admin().storage.from(bucket).remove([key]);
  if (error) throw new Error(`delete failed: ${error.message}`);
}

/** The file's bytes and type (the Store API serves the online store's pictures this way, docs/27); null = not there. */
export async function readFile(bucket: Bucket, key: string): Promise<{ body: ArrayBuffer; contentType: string } | null> {
  if (desktop()) return null;
  const { data, error } = await admin().storage.from(bucket).download(key);
  if (error || !data) return null;
  return { body: await data.arrayBuffer(), contentType: data.type || "application/octet-stream" };
}
