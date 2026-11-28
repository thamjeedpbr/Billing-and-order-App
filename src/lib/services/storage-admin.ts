"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { action, AppError, superAction } from "@/lib/actions";
import { requirePermission, requireSuperAdmin } from "@/lib/auth/session";
import { getControlDb, getDb } from "@/lib/db/client";
import { logEvent, logPlatform } from "@/lib/db/log";
import { PLATFORM, storageLocked } from "@/lib/files/config";
import { businessesWithOwnStorage, checkStore, configForTest, retryCopy, saveStorage, stopCopy, storageView, type StorageView } from "@/lib/files/manage";

/** docs/12 §6b — Super admin › Storage (the platform default) and Settings › Storage (a business's own store). */
const input = z.object({
  provider: z.enum(["platform", "supabase", "s3"]),
  preset: z.string().max(20).nullish(),
  endpoint: z.string().max(300).nullish(),
  region: z.string().max(40).nullish(),
  bucket: z.string().max(63).nullish(),
  accessKeyId: z.string().max(200).nullish(),
  secret: z.string().max(400).nullish(),
  pathStyle: z.boolean().optional(),
});

const desktopRefuse = () => { if (process.env.APP_RUNTIME === "desktop") throw new AppError("Storage is set up in the cloud app; this PC keeps its files in its own data folder."); };

// ── the platform ─────────────────────────────────────────────────────────────────────────────────────────────────────
export async function platformStorageView(): Promise<{ view: StorageView; own: Awaited<ReturnType<typeof businessesWithOwnStorage>> }> {
  await requireSuperAdmin();
  return { view: await storageView(PLATFORM), own: await businessesWithOwnStorage() };
}

export const savePlatformStorage = superAction({
  schema: input,
  run: async (i, session) => {
    desktopRefuse();
    const r = await saveStorage(PLATFORM, i, session.user.id);
    await logPlatform(await getControlDb(), { businessId: 0, userId: session.user.id, entity: "storage_configs", entityId: 0, action: "updated", changes: { provider: i.provider, preset: i.preset ?? null, endpoint: i.endpoint ?? null, bucket: i.bucket ?? null, moved: r.moved } });
    revalidatePath("/admin/storage");
    return r;
  },
});

export const testPlatformStorage = superAction({
  schema: input,
  run: async (i) => { desktopRefuse(); await testOnly(PLATFORM, i); return { ok: true }; },
});

export const retryPlatformCopy = superAction({ schema: z.object({}), run: async () => { await retryCopy(PLATFORM); revalidatePath("/admin/storage"); return { ok: true }; } });
export const stopPlatformCopy = superAction({ schema: z.object({}), run: async (_i, session) => {
  await stopCopy(PLATFORM);
  await logPlatform(await getControlDb(), { businessId: 0, userId: session.user.id, entity: "storage_configs", entityId: 0, action: "copy_stopped", changes: {} });
  revalidatePath("/admin/storage"); return { ok: true };
} });

// ── a business's own store ───────────────────────────────────────────────────────────────────────────────────────────
const bizOf = (session: { business: { id: number } | null }) => { if (!session.business) throw new AppError("Open a business first"); return session.business.id; };

export async function businessStorageView(): Promise<StorageView & { locked: boolean }> {
  const session = await requirePermission("settings.storage");
  const bid = bizOf(session);
  return { ...(await storageView(bid)), locked: await storageLocked(bid) };
}

/** docs/31 §A2: refused while Super admin manages the business's storage. */
async function notLocked(bid: number) {
  if (await storageLocked(bid)) throw new AppError("Storage is managed by your provider — ask them to make a change");
}

export const saveBusinessStorage = action({
  schema: input,
  permission: "settings.storage",
  run: async (i, session) => {
    desktopRefuse();
    const bid = bizOf(session);
    await notLocked(bid);
    if (i.provider === "supabase") throw new AppError("Pick your own store, or the default", "provider");
    const r = await saveStorage(bid, i, session.user.id);
    await logEvent(await getDb(), { businessId: bid, userId: session.user.id, entity: "storage_configs", entityId: bid, action: "updated", changes: { provider: i.provider, preset: i.preset ?? null, endpoint: i.endpoint ?? null, bucket: i.bucket ?? null, moved: r.moved } });
    revalidatePath("/settings/storage");
    return r;
  },
});

export const testBusinessStorage = action({
  schema: input,
  permission: "settings.storage",
  run: async (i, session) => {
    desktopRefuse();
    if (i.provider !== "s3") throw new AppError("Fill in your store first", "provider");
    await testOnly(bizOf(session), i);
    return { ok: true };
  },
});

export const retryBusinessCopy = action({ schema: z.object({}), permission: "settings.storage", run: async (_i, session) => { await notLocked(bizOf(session)); await retryCopy(bizOf(session)); revalidatePath("/settings/storage"); return { ok: true }; } });
export const stopBusinessCopy = action({ schema: z.object({}), permission: "settings.storage", run: async (_i, session) => {
  const bid = bizOf(session);
  await notLocked(bid);
  await stopCopy(bid);
  await logEvent(await getDb(), { businessId: bid, userId: session.user.id, entity: "storage_configs", entityId: bid, action: "copy_stopped", changes: {} });
  revalidatePath("/settings/storage"); return { ok: true };
} });

/** The test alone: the same checks as Save, nothing stored. */
async function testOnly(owner: number, i: z.infer<typeof input>) {
  await checkStore(owner, await configForTest(owner, i));
}
