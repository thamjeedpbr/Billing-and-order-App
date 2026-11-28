import "server-only";
import { and, eq, ne, sql } from "drizzle-orm";
import { AppError } from "@/lib/errors";
import { getControlDb, schema as s } from "@/lib/db/client";
import { withBusiness } from "@/lib/db/tenant";
import { seal } from "@/lib/db/secret-box";
import { enqueue } from "@/lib/jobs/queue";
import { makeStore, type StoreConfig } from "./drivers";
import { checkEndpoint, configOfRow, ownerOfKey, PLATFORM, previousOf, resolveStorage, sameConfig, storageRows, type StorageRow } from "./config";
import { STORAGE_PRESETS } from "./presets";

/**
 * docs/12 §6b — setting up a store (Super admin › Storage for the platform default, Settings › Storage for a business),
 * the connection test, and the copy of files from the store before. Files are never deleted from the old store: once
 * the copy is done it is simply no longer read.
 */
export const BUCKETS = ["products", "attachments", "exports", "statements"] as const;
const CHECK_DIR = ".storage-check";

export type StorageInput = {
  provider: "platform" | "supabase" | "s3"; preset?: string | null;
  endpoint?: string | null; region?: string | null; bucket?: string | null; accessKeyId?: string | null;
  secret?: string | null; pathStyle?: boolean;
};

export type StorageView = {
  provider: "platform" | "supabase" | "s3"; preset: string | null; endpoint: string | null; region: string | null; bucket: string | null;
  accessKeyId: string | null; secretSaved: boolean; pathStyle: boolean; source: "own" | "platform" | "built-in";
  copyStatus: string; copyCopied: number; copyError: string | null; copying: boolean;
  lastCheckedAt: string | null; lastError: string | null; updatedAt: string | null;
};

export async function storageView(owner: number): Promise<StorageView> {
  const { own, platform } = await storageRows(owner);
  const row = owner === PLATFORM ? platform : own;
  const r = await resolveStorage(owner);
  const provider = (row?.provider ?? (owner === PLATFORM ? "supabase" : "platform")) as StorageView["provider"];
  return {
    provider, preset: row?.preset ?? null, endpoint: row?.endpoint ?? null, region: row?.region ?? null, bucket: row?.bucket ?? null,
    accessKeyId: row?.accessKeyId ?? null, secretSaved: !!row?.secretSealed, pathStyle: row?.pathStyle ?? true, source: r.source,
    copyStatus: row?.copyStatus ?? "idle", copyCopied: row?.copyCopied ?? 0, copyError: row?.copyError ?? null, copying: !!row?.previousSealed,
    lastCheckedAt: row?.lastCheckedAt?.toISOString() ?? null, lastError: row?.lastError ?? null, updatedAt: row?.updatedAt?.toISOString() ?? row?.createdAt.toISOString() ?? null,
  };
}

/** The store the input describes (secret left blank = the one saved). */
async function configOf(owner: number, input: StorageInput, row: StorageRow | undefined): Promise<StoreConfig | null> {
  if (input.provider === "platform") {
    if (owner === PLATFORM) throw new AppError("Pick a store", "provider");
    return null;
  }
  if (input.provider === "supabase") {
    if (owner !== PLATFORM) throw new AppError("Pick a store", "provider");
    return { kind: "supabase" };
  }
  const saved = row?.provider === "s3" && row.secretSealed ? { accessKeyId: row.accessKeyId ?? "", secret: (await configOfRow(row) as { secret: string }).secret } : null;
  return s3ConfigOf(owner, input, saved);
}

/**
 * The S3 store the fields describe, checked field by field (AppError on the field). A blank secret keeps `saved`'s
 * when the access key is the same. Also used for backup destinations (lib/files/backup-store.ts).
 */
export function s3ConfigOf(owner: number, input: Omit<StorageInput, "provider">, saved: { accessKeyId: string; secret: string } | null): StoreConfig & { kind: "s3" } {
  const endpoint = (input.endpoint ?? "").trim().replace(/\/+$/, "");
  const bad = checkEndpoint(endpoint, owner === PLATFORM);
  if (bad) throw new AppError(bad, "endpoint");
  if (/[<>]/.test(endpoint)) throw new AppError("Replace the <…> part with your own value", "endpoint");
  const bucket = (input.bucket ?? "").trim();
  if (!/^[a-z0-9][a-z0-9.\-_]{1,61}[a-z0-9]$/.test(bucket)) throw new AppError("The bucket's name: lowercase letters, digits, dots and dashes", "bucket");
  const region = (input.region ?? "").trim() || "auto";
  if (!/^[a-z0-9-]{1,40}$/.test(region)) throw new AppError("A region like auto, ap-south-1 or blr1", "region");
  const accessKeyId = (input.accessKeyId ?? "").trim();
  if (!accessKeyId || /\s/.test(accessKeyId)) throw new AppError("The access key ID", "accessKeyId");
  let secret = (input.secret ?? "").trim();
  if (!secret && saved && saved.accessKeyId === accessKeyId) secret = saved.secret;
  if (!secret) throw new AppError("The secret access key", "secret");
  return { kind: "s3", endpoint, region, bucket, accessKeyId, secret, pathStyle: input.pathStyle ?? true };
}

/** Write, read back, list and delete a small file under the owner's own folder. Throws with what went wrong. */
export async function checkStore(owner: number, c: StoreConfig): Promise<void> {
  const st = makeStore(c);
  const dir = `${owner === PLATFORM ? "" : `${owner}/`}${CHECK_DIR}/`;
  const key = `${dir}${crypto.randomUUID()}.txt`;
  const text = `Quikpair storage check ${new Date().toISOString()}`;
  const step = async <T>(what: string, fn: () => Promise<T>) => { try { return await fn(); } catch (e) { throw new AppError(`${what}: ${clean(e)}`); } };
  for (const b of BUCKETS) {
    if (c.kind === "supabase" && b !== "exports") continue; // the built-in buckets exist already; one write is enough
    await step(`Couldn't save a test file${c.kind === "s3" ? "" : ` in ${b}`}`, () => st.put(b, key, new TextEncoder().encode(text), "text/plain"));
    const back = await step("Couldn't read the test file back", () => st.get(b, key));
    if (!back || new TextDecoder().decode(back.body) !== text) throw new AppError("The test file came back different — check the bucket and address");
    const listed = await step("Couldn't list files (the key needs List permission)", () => st.list(b, dir, null, 10));
    if (!listed.includes(key)) throw new AppError("The test file didn't show in the bucket's list — check the bucket's name and path-style setting");
    await step("Couldn't delete the test file (the key needs Delete permission)", () => st.del(b, key));
    if (c.kind === "s3") break; // one bucket, folders inside: one round is enough
  }
}

const clean = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/(X-Amz-[A-Za-z]+=)[^&\s]+/g, "$1…").slice(0, 300);

/**
 * Save a store (after testing it). A change of store keeps the one before in `previous_sealed` and queues the copy of
 * the owner's files across; until it is done, files not yet copied are read from the store before.
 */
export async function saveStorage(owner: number, input: StorageInput, userId: number): Promise<{ moved: boolean }> {
  const { own, platform } = await storageRows(owner);
  const row = owner === PLATFORM ? platform : own;
  if (row?.previousSealed) throw new AppError("Files are still being copied from the store before. Wait for the copy to finish, or stop it, before changing the store again.");
  const next = await configOf(owner, input, row);
  const before = (await resolveStorage(owner)).config;
  const after = next ?? (platform && platform.provider !== "platform" ? await configOfRow(platform) : { kind: "supabase" as const });
  await checkStore(owner, after);
  const moved = !sameConfig(before, after);
  const preset = input.provider === "s3" ? (STORAGE_PRESETS.some((p) => p.key === input.preset) ? input.preset! : "other") : null;
  const values = {
    provider: input.provider, preset,
    endpoint: next?.kind === "s3" ? next.endpoint : null, region: next?.kind === "s3" ? next.region : null, bucket: next?.kind === "s3" ? next.bucket : null,
    accessKeyId: next?.kind === "s3" ? next.accessKeyId : null, secretSealed: next?.kind === "s3" ? await seal(next.secret) : null,
    pathStyle: next?.kind === "s3" ? next.pathStyle : true,
    previousSealed: moved ? await seal(JSON.stringify(before)) : null,
    copyStatus: moved ? "copying" : "idle", copyCopied: 0, copyError: null,
    lastCheckedAt: new Date(), lastError: null, updatedBy: userId, updatedAt: new Date(),
  };
  const db = await getControlDb();
  await db.insert(s.storageConfigs).values({ businessId: owner, ...values }).onConflictDoUpdate({ target: s.storageConfigs.businessId, set: values });
  if (moved) await queueCopy(owner);
  return { moved };
}

async function queueCopy(owner: number) {
  await withBusiness(null, () => enqueue("storage_copy", { owner }, { businessId: owner || undefined, idempotencyKey: `storage_copy:${owner}:${Date.now()}` }));
}

/** Copy again after a failure (the store before is still kept). */
export async function retryCopy(owner: number) {
  const db = await getControlDb();
  const [row] = await db.select().from(s.storageConfigs).where(eq(s.storageConfigs.businessId, owner));
  if (!row?.previousSealed) throw new AppError("There is nothing left to copy");
  await db.update(s.storageConfigs).set({ copyStatus: "copying", copyError: null, updatedAt: new Date() }).where(eq(s.storageConfigs.businessId, owner));
  await queueCopy(owner);
}

/** Stop reading the store before: files not yet copied stay there and are no longer shown. */
export async function stopCopy(owner: number) {
  const db = await getControlDb();
  await db.update(s.storageConfigs).set({ previousSealed: null, copyStatus: "idle", copyError: null, updatedAt: new Date() }).where(eq(s.storageConfigs.businessId, owner));
}

type Progress = { b?: number; after?: string | null; copied?: number; failed?: number; error?: string | null };
const BATCH = 400, BUDGET_MS = 45_000;

/** The storage_copy job: a slice of files per run (the queue runs it again with `progress`), then the old store is let go. */
export async function storageCopyJob(job: { payload: unknown; progress: Record<string, unknown> }) {
  const owner = Number((job.payload as { owner?: number }).owner ?? -1);
  const db = await getControlDb();
  const [row] = await db.select().from(s.storageConfigs).where(eq(s.storageConfigs.businessId, owner));
  const prev = await previousOf(row);
  if (!row || !prev) return { done: true as const, result: { skipped: "nothing to copy" } };
  const from = makeStore(prev);
  const to = (await resolveStorage(owner)).store;
  // the platform's copy moves every business on the default store — not those with a store of their own
  const ownStores = owner === PLATFORM
    ? new Set((await db.select({ id: s.storageConfigs.businessId }).from(s.storageConfigs).where(and(ne(s.storageConfigs.businessId, PLATFORM), ne(s.storageConfigs.provider, "platform")))).map((r) => r.id))
    : new Set<number>();
  const p: Required<Progress> = { b: 0, after: null, copied: 0, failed: 0, error: null, ...(job.progress as Progress) };
  const prefix = owner === PLATFORM ? "" : `${owner}/`;
  const start = Date.now();
  try {
  while (p.b < BUCKETS.length) {
    const bucket = BUCKETS[p.b]!;
    const keys = await from.list(bucket, prefix, p.after, BATCH);
    for (const key of keys) {
      p.after = key;
      if (key.includes(`${CHECK_DIR}/`) || (owner === PLATFORM && ownStores.has(ownerOfKey(key)))) continue;
      try {
        if (await to.has(bucket, key)) continue;
        const got = await from.get(bucket, key);
        if (!got) continue;
        await to.put(bucket, key, got.body, got.contentType);
        p.copied++;
      } catch (e) { p.failed++; p.error = `${bucket}/${key}: ${clean(e)}`; }
      if (Date.now() - start > BUDGET_MS) break;
    }
    await db.update(s.storageConfigs).set({ copyCopied: p.copied }).where(eq(s.storageConfigs.businessId, owner));
    if (Date.now() - start > BUDGET_MS) return { done: false as const, progress: p };
    if (keys.length < BATCH) { p.b++; p.after = null; }
  }
  } catch (e) {
    // the store before (or the new one) can't be reached at all: say so, and let the queue try again with back-off
    await db.update(s.storageConfigs).set({ copyStatus: "failed", copyError: clean(e), copyCopied: p.copied, updatedAt: new Date() }).where(eq(s.storageConfigs.businessId, owner));
    throw e;
  }
  if (p.failed) {
    await db.update(s.storageConfigs).set({ copyStatus: "failed", copyError: `${p.failed} file(s) couldn't be copied. Last: ${p.error}`, copyCopied: p.copied, updatedAt: new Date() }).where(eq(s.storageConfigs.businessId, owner));
  } else {
    await db.update(s.storageConfigs).set({ previousSealed: null, copyStatus: "idle", copyError: null, copyCopied: p.copied, updatedAt: sql`now()` }).where(eq(s.storageConfigs.businessId, owner));
  }
  return { done: true as const, result: { copied: p.copied, failed: p.failed } };
}

/** For Super admin › Storage: the businesses that keep their files in a store of their own. */
export async function businessesWithOwnStorage() {
  const db = await getControlDb();
  return db.select({ id: s.storageConfigs.businessId, name: s.businesses.name, preset: s.storageConfigs.preset, bucket: s.storageConfigs.bucket, copyStatus: s.storageConfigs.copyStatus, copying: sql<boolean>`${s.storageConfigs.previousSealed} is not null` })
    .from(s.storageConfigs).innerJoin(s.businesses, eq(s.businesses.id, s.storageConfigs.businessId))
    .where(and(ne(s.storageConfigs.businessId, PLATFORM), ne(s.storageConfigs.provider, "platform")));
}

/** What "Test connection" checks: the store the form describes (the default store, for "use the default"). */
export async function configForTest(owner: number, input: StorageInput): Promise<StoreConfig> {
  const { own, platform } = await storageRows(owner);
  const next = await configOf(owner, input, owner === PLATFORM ? platform : own);
  return next ?? (platform && platform.provider !== "platform" ? await configOfRow(platform) : { kind: "supabase" });
}
