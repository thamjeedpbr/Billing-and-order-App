import "server-only";
import { cache } from "react";
import { inArray } from "drizzle-orm";
import { getControlDb, schema as s } from "@/lib/db/client";
import { open } from "@/lib/db/secret-box";
import { makeStore, type Store, type StoreConfig } from "./drivers";

/**
 * docs/12 §6b — which store a file is in. The owner comes from the key: `<business_id>/…` is that business's, anything
 * else (`log-trim/…`) is the platform's (0). A business's own store (Settings › Storage) wins; otherwise the platform
 * default (Super admin › Storage); with neither, the server's own Supabase Storage. While a change of store is being
 * copied across, the store before it is still read from (`fallbacks`).
 */
export const PLATFORM = 0;

export function ownerOfKey(key: string): number {
  const m = /^(\d+)\//.exec(key);
  return m ? Number(m[1]) : PLATFORM;
}

export type StorageRow = typeof s.storageConfigs.$inferSelect;
export type Resolved = { config: StoreConfig; store: Store; fallbacks: Store[]; source: "own" | "platform" | "built-in" };

export async function configOfRow(row: StorageRow): Promise<StoreConfig> {
  if (row.provider !== "s3") return { kind: "supabase" };
  return {
    kind: "s3", endpoint: row.endpoint ?? "", region: row.region ?? "auto", bucket: row.bucket ?? "",
    accessKeyId: row.accessKeyId ?? "", secret: row.secretSealed ? await open(row.secretSealed) : "", pathStyle: row.pathStyle,
  };
}
export async function previousOf(row: StorageRow | undefined): Promise<StoreConfig | null> {
  if (!row?.previousSealed) return null;
  try { return JSON.parse(await open(row.previousSealed)) as StoreConfig; } catch { return null; }
}

export const storageRows = cache(async (owner: number): Promise<{ own: StorageRow | undefined; platform: StorageRow | undefined }> => {
  const ids = owner === PLATFORM ? [PLATFORM] : [owner, PLATFORM];
  const rows = await (await getControlDb()).select().from(s.storageConfigs).where(inArray(s.storageConfigs.businessId, ids));
  return { own: owner === PLATFORM ? undefined : rows.find((r) => r.businessId === owner), platform: rows.find((r) => r.businessId === PLATFORM) };
});

/** Same answer for one owner within a request; a job or a cron tick asks again each time. */
export const resolveStorage = cache(async (owner: number): Promise<Resolved> => {
  const { own, platform } = await storageRows(owner);
  const usesOwn = !!own && own.provider !== "platform";
  const platformConfig: StoreConfig = platform && platform.provider !== "platform" ? await configOfRow(platform) : { kind: "supabase" };
  const config = usesOwn ? await configOfRow(own!) : platformConfig;
  const before = [await previousOf(own), usesOwn ? null : await previousOf(platform)].filter((c): c is StoreConfig => !!c);
  return {
    config, store: makeStore(config), fallbacks: before.map(makeStore),
    source: usesOwn ? "own" : platform && platform.provider !== "platform" ? "platform" : "built-in",
  };
});

export const sameConfig = (a: StoreConfig, b: StoreConfig) =>
  a.kind === b.kind && (a.kind === "supabase" || (b.kind === "s3" && a.endpoint === b.endpoint && a.bucket === b.bucket && a.accessKeyId === b.accessKeyId && a.region === b.region && a.pathStyle === b.pathStyle));

/**
 * An address the server may call. A business's own store must be a public https address: no localhost, no private or
 * link-local network (the server would otherwise make requests into its own network for anyone with the permission).
 */
export function checkEndpoint(raw: string, allowPrivate: boolean): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return "A full address, like https://<account>.r2.cloudflarestorage.com"; }
  if (u.username || u.password) return "No user name or password in the address — use the access key fields";
  if (u.search || u.hash) return "Just the address, without ? or #";
  if (u.protocol !== "https:" && !(allowPrivate && u.protocol === "http:")) return "The address must start with https://";
  if (allowPrivate) return null;
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || !h.includes(".") && !h.includes(":")) return "Use the store's public internet address";
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224) return "Use the store's public internet address";
  }
  if (h.includes(":") && (h === "::1" || h === "::" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith("::ffff:"))) return "Use the store's public internet address";
  return null;
}

/** docs/31 §A2 — Super admin manages this business's storage and backups: the business sees them, read only. */
export async function storageLocked(bid: number): Promise<boolean> {
  return !!(await storageRows(bid)).own?.lockedByAdmin;
}
