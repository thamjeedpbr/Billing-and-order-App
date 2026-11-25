"use server";
import { and, eq, gt } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { action, AppError, superAction } from "@/lib/actions";
import { requirePermission, requireSuperAdmin } from "@/lib/auth/session";
import { getControlDb, getDb, schema as s } from "@/lib/db/client";
import { logEvent, logPlatform } from "@/lib/db/log";
import { signedUrl } from "@/lib/files/storage";
import { resolveStorage } from "@/lib/files/config";
import { backupPolicy, backupRunsOf, backupSummary, KEEP_CHOICES, queueBackupNow, setBackupSettings } from "./backups";

/** docs/12 §6c — Super admin › Storage › Daily backups, and Settings › Backups. */
const keep = z.number().int().refine((n) => (KEEP_CHOICES as readonly number[]).includes(n), "Pick one of the choices");

export async function platformBackupView() {
  await requireSuperAdmin();
  return { policy: await backupPolicy(0), summary: await backupSummary() };
}

export const savePlatformBackup = superAction({
  schema: z.object({ enabled: z.boolean(), keepDays: keep }),
  run: async (i, session) => {
    await setBackupSettings(0, i, session.user.id);
    await logPlatform(await getControlDb(), { businessId: 0, userId: session.user.id, entity: "backup_settings", entityId: 0, action: "updated", changes: i });
    revalidatePath("/admin/storage");
    return { ok: true };
  },
});

const bizOf = (session: { business: { id: number } | null }) => { if (!session.business) throw new AppError("Open a business first"); return session.business.id; };

export type BackupRunView = { id: number; at: string; status: string; bytes: number | null; error: string | null; manual: boolean };
export async function businessBackupView() {
  const session = await requirePermission("settings.backup");
  const bid = bizOf(session);
  const [policy, runs, store] = await Promise.all([backupPolicy(bid), backupRunsOf(bid), resolveStorage(bid)]);
  return {
    policy, store: store.source,
    runs: runs.map((r): BackupRunView => ({ id: r.id, at: r.startedAt.toISOString(), status: r.status, bytes: r.bytes, error: r.error, manual: r.manual })),
  };
}

export const saveBusinessBackup = action({
  schema: z.object({ keepDays: keep.nullable() }),
  permission: "settings.backup",
  run: async (i, session) => {
    const bid = bizOf(session);
    await setBackupSettings(bid, { keepDays: i.keepDays }, session.user.id);
    await logEvent(await getDb(), { businessId: bid, userId: session.user.id, entity: "backup_settings", entityId: bid, action: "updated", changes: i });
    revalidatePath("/settings/backups");
    return { ok: true };
  },
});

export const backupNow = action({
  schema: z.object({}),
  permission: "settings.backup",
  run: async (_i, session) => {
    const bid = bizOf(session);
    if (process.env.APP_RUNTIME === "desktop") throw new AppError("On this PC, use Backups in the desktop app's menu");
    const db = await getControlDb();
    const [recent] = await db.select({ id: s.backupRuns.id }).from(s.backupRuns)
      .where(and(eq(s.backupRuns.businessId, bid), eq(s.backupRuns.manual, true), gt(s.backupRuns.startedAt, new Date(Date.now() - 30 * 60_000)))).limit(1);
    if (recent) throw new AppError("A backup was made in the last 30 minutes. Try again later.");
    await queueBackupNow(bid, session.user.id);
    return { ok: true };
  },
});

export const backupDownload = action({
  schema: z.object({ id: z.number().int().positive() }),
  permission: "settings.backup",
  run: async ({ id }, session) => {
    const bid = bizOf(session);
    const [r] = await (await getControlDb()).select().from(s.backupRuns).where(and(eq(s.backupRuns.id, id), eq(s.backupRuns.businessId, bid)));
    if (!r || r.status !== "ok" || !r.key) throw new AppError("That backup isn't there any more");
    await logEvent(await getDb(), { businessId: bid, userId: session.user.id, entity: "backup_runs", entityId: id, action: "downloaded", changes: {} });
    return { url: await signedUrl("exports", r.key, 600) };
  },
});
