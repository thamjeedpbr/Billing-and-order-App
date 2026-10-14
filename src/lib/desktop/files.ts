import "server-only";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { sign, verify } from "@/lib/auth/signing";

/**
 * Desktop app file storage (lib/files/storage.ts): `<DESKTOP_DATA_DIR>/files/<bucket>/<key>`. Links are
 * `/api/files/<bucket>/<key>?exp=…&sig=…`, valid for the same time a Supabase signed URL would be.
 */
const BUCKETS = new Set(["products", "attachments", "exports", "statements"]);
const root = () => path.join(process.env.DESKTOP_DATA_DIR || path.join(process.cwd(), ".desktop-data"), "files");

/** The file's path, refusing anything that would step outside its bucket ("..", absolute keys). */
export function localPath(bucket: string, key: string): string {
  if (!BUCKETS.has(bucket)) throw new Error("unknown bucket");
  const base = path.join(root(), bucket);
  const p = path.resolve(base, key);
  if (!p.startsWith(base + path.sep)) throw new Error("bad key");
  return p;
}

export async function saveLocal(bucket: string, key: string, body: Blob | ArrayBuffer | Uint8Array) {
  const p = localPath(bucket, key);
  await mkdir(path.dirname(p), { recursive: true });
  const bytes = body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : body instanceof ArrayBuffer ? new Uint8Array(body) : body;
  await writeFile(p, bytes);
  return key;
}

export async function deleteLocal(bucket: string, key: string) {
  await rm(localPath(bucket, key), { force: true });
}

export async function localUrl(bucket: string, key: string, expiresInSeconds: number) {
  const exp = Date.now() + expiresInSeconds * 1000;
  const sig = await sign("file", `${bucket}/${key}/${exp}`);
  return `/api/files/${bucket}/${key.split("/").map(encodeURIComponent).join("/")}?exp=${exp}&sig=${sig}`;
}

export async function readSigned(bucket: string, key: string, exp: string | null, sig: string | null): Promise<Uint8Array | null> {
  if (!exp || Number(exp) < Date.now() || !(await verify("file", `${bucket}/${key}/${exp}`, sig))) return null;
  try { return new Uint8Array(await readFile(localPath(bucket, key))); } catch { return null; }
}
