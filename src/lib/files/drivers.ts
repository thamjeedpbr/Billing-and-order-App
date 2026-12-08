import "server-only";
import { createClient } from "@supabase/supabase-js";
import { AwsClient } from "aws4fetch";

/**
 * docs/12 §6b — the two kinds of file store. Each logical bucket (products, attachments, exports, statements) is a bucket
 * of its own in Supabase Storage, and a folder (`<bucket>/<key>`) inside the one bucket of an S3-compatible store.
 * Keys never change between stores, so a record that points at a file keeps working after a move.
 */
export type S3Config = { endpoint: string; region: string; bucket: string; accessKeyId: string; secret: string; pathStyle: boolean };
export type StoreConfig = { kind: "supabase" } | ({ kind: "s3" } & S3Config);
export type Body = Blob | ArrayBuffer | Uint8Array;

export interface Store {
  readonly label: string;
  put(bucket: string, key: string, body: Body, contentType: string): Promise<void>;
  /** A short-lived link to the file; null = it isn't there (when the store can tell cheaply). `download`: the link saves
   *  the file under that name instead of opening it. */
  sign(bucket: string, key: string, seconds: number, download?: string): Promise<string | null>;
  get(bucket: string, key: string): Promise<{ body: ArrayBuffer; contentType: string } | null>;
  has(bucket: string, key: string): Promise<boolean>;
  del(bucket: string, key: string): Promise<void>;
  /** Keys under a prefix, in key order, after `after`; at most `limit`. */
  list(bucket: string, prefix: string, after: string | null, limit: number): Promise<string[]>;
}

const TIMEOUT = 30_000;

export function makeStore(c: StoreConfig): Store {
  return c.kind === "s3" ? s3Store(c) : supabaseStore();
}

// ── Supabase Storage of the server's own project (SUPABASE_SERVICE_ROLE_KEY) ─────────────────────────────────────────
function supabaseStore(): Store {
  const sb = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } }).storage;
  const split = (key: string) => { const i = key.lastIndexOf("/"); return i < 0 ? ["", key] : [key.slice(0, i), key.slice(i + 1)]; };
  async function walk(bucket: string, dir: string, out: string[]) {
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await sb().from(bucket).list(dir, { limit: 1000, offset, sortBy: { column: "name", order: "asc" } });
      if (error) throw new Error(`list failed: ${error.message}`);
      for (const it of data ?? []) {
        const path = dir ? `${dir}/${it.name}` : it.name;
        if (it.id === null) await walk(bucket, path, out); else out.push(path);
      }
      if ((data?.length ?? 0) < 1000) return;
    }
  }
  return {
    label: "Supabase Storage",
    async put(bucket, key, body, contentType) {
      const { error } = await sb().from(bucket).upload(key, body, { contentType, upsert: true });
      if (error) throw new Error(`upload failed: ${error.message}`);
    },
    async sign(bucket, key, seconds, download) {
      const { data, error } = await sb().from(bucket).createSignedUrl(key, seconds, download ? { download } : undefined);
      if (error || !data) { if (/not.?found/i.test(error?.message ?? "")) return null; throw new Error(`sign failed: ${error?.message}`); }
      return data.signedUrl;
    },
    async get(bucket, key) {
      const { data, error } = await sb().from(bucket).download(key);
      if (error || !data) return null;
      return { body: await data.arrayBuffer(), contentType: data.type || "application/octet-stream" };
    },
    async has(bucket, key) {
      const [dir, name] = split(key);
      const { data, error } = await sb().from(bucket).list(dir, { limit: 100, search: name });
      if (error) throw new Error(`check failed: ${error.message}`);
      return !!data?.some((it) => it.name === name && it.id !== null);
    },
    async del(bucket, key) {
      const { error } = await sb().from(bucket).remove([key]);
      if (error) throw new Error(`delete failed: ${error.message}`);
    },
    async list(bucket, prefix, after, limit) {
      const all: string[] = [];
      const dir = prefix.replace(/\/+$/, "");
      await walk(bucket, dir, all);
      return all.filter((k) => k.startsWith(prefix) && (after === null || k > after)).sort().slice(0, limit);
    },
  };
}

// ── any S3-compatible store: Cloudflare R2, AWS S3, Supabase S3, Backblaze B2, Wasabi, DigitalOcean Spaces, MinIO ──────
const enc = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** `attachment; filename="bill.pdf"; filename*=UTF-8''bill.pdf` — a plain-ASCII name plus the exact one (RFC 6266). */
export function contentDisposition(name: string): string {
  const ascii = name.normalize("NFKD").replace(/[^\x20-\x7e]/g, "").replace(/["\\]/g, "").trim() || "file";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export function bucketBase(c: S3Config): string {
  const u = new URL(c.endpoint);
  const path = u.pathname.replace(/\/+$/, "");
  return c.pathStyle ? `${u.origin}${path}/${encodeURIComponent(c.bucket)}` : `${u.protocol}//${c.bucket}.${u.host}${path}`;
}

function s3Store(c: S3Config): Store {
  const aws = new AwsClient({ accessKeyId: c.accessKeyId, secretAccessKey: c.secret, service: "s3", region: c.region || "auto" });
  const base = bucketBase(c);
  const url = (bucket: string, key: string) => `${base}/${enc(`${bucket}/${key}`)}`;
  const fail = async (what: string, res: Response) => {
    const text = await res.text().catch(() => "");
    const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1];
    const msg = /<Message>([^<]+)<\/Message>/.exec(text)?.[1];
    return new Error(`${what} failed: ${res.status}${code ? ` ${code}` : ""}${msg ? ` — ${unxml(msg)}` : ""}`);
  };
  return {
    label: "S3-compatible storage",
    async put(bucket, key, body, contentType) {
      const data = body instanceof Blob ? await body.arrayBuffer() : body;
      // a big file (a PC's backup, docs/38) on a slow line: 30 s plus 1 s for every 25 KB
      const res = await aws.fetch(url(bucket, key), { method: "PUT", body: data as BodyInit, headers: { "content-type": contentType }, signal: AbortSignal.timeout(TIMEOUT + Math.ceil(data.byteLength / 25)) });
      if (!res.ok) throw await fail("upload", res);
    },
    async sign(bucket, key, seconds, download) {
      const u = new URL(url(bucket, key));
      u.searchParams.set("X-Amz-Expires", String(Math.max(1, Math.min(seconds, 604_800))));
      if (download) u.searchParams.set("response-content-disposition", contentDisposition(download));
      const req = await aws.sign(u.toString(), { method: "GET", aws: { signQuery: true } });
      return req.url;
    },
    async get(bucket, key) {
      const res = await aws.fetch(url(bucket, key), { method: "GET", signal: AbortSignal.timeout(TIMEOUT) });
      if (res.status === 404) return null;
      if (!res.ok) throw await fail("download", res);
      return { body: await res.arrayBuffer(), contentType: res.headers.get("content-type") || "application/octet-stream" };
    },
    async has(bucket, key) {
      const res = await aws.fetch(url(bucket, key), { method: "HEAD", signal: AbortSignal.timeout(TIMEOUT) });
      if (res.status === 404) return false;
      if (!res.ok) throw await fail("check", res);
      return true;
    },
    async del(bucket, key) {
      const res = await aws.fetch(url(bucket, key), { method: "DELETE", signal: AbortSignal.timeout(TIMEOUT) });
      if (!res.ok && res.status !== 404) throw await fail("delete", res);
    },
    async list(bucket, prefix, after, limit) {
      const folder = `${bucket}/`;
      const q = new URLSearchParams({ "list-type": "2", prefix: folder + prefix, "max-keys": String(Math.min(limit, 1000)) });
      if (after !== null) q.set("start-after", folder + after);
      const res = await aws.fetch(`${base}?${q}`, { method: "GET", signal: AbortSignal.timeout(TIMEOUT) });
      if (!res.ok) throw await fail("list", res);
      const xml = await res.text();
      return [...xml.matchAll(/<Key>([^<]*)<\/Key>/g)].map((m) => unxml(m[1]!)).filter((k) => k.startsWith(folder)).map((k) => k.slice(folder.length));
    },
  };
}
