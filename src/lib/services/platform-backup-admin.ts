"use server";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AppError, superAction } from "@/lib/actions";
import { requireSuperAdmin } from "@/lib/auth/session";
import { getControlDb, schema as s } from "@/lib/db/client";
import { logPlatform } from "@/lib/db/log";
import { seal } from "@/lib/db/secret-box";
import { checkBackupStore, destOf, folderOf, makePassphrase, presetLabel, type Slot } from "@/lib/files/backup-store";
import { gdriveWebClient } from "@/lib/files/gdrive-web";
import { s3ConfigOf } from "@/lib/files/manage";
import { KEY_SLOT, PLATFORM, platformPassphrase, platformPlaces, platformRuns, queuePlatformBackupNow } from "./platform-backup";

/** docs/31 §A5 — Super admin › Storage › Platform backup: where the main database's daily copy goes. */
export type PlatformPlaceView = { slot: string; label: string; detail: string; lastOkAt: string | null; lastError: string | null };
export type PlatformDbBackupView = {
  places: PlatformPlaceView[];
  hasPassphrase: boolean;
  gdriveReady: boolean;
  runs: Array<{ id: number; at: string; status: string; bytes: number | null; place: string; note: string | null }>;
};

export async function platformDbBackupView(): Promise<PlatformDbBackupView> {
  await requireSuperAdmin();
  const rows = await platformPlaces();
  const places = rows.map((r): PlatformPlaceView => ({
    slot: r.slot,
    label: r.mode === "gdrive" ? "Google Drive" : r.mode === "s3" ? presetLabel(r.preset) : "The default store",
    detail: r.mode === "gdrive" ? [r.accessKeyId, r.prefix].filter(Boolean).join(" · ") : r.mode === "s3" ? `${r.bucket}/${folderOf(r.prefix)}` : "Where businesses' files go unless they have their own",
    lastOkAt: r.lastOkAt?.toISOString() ?? null, lastError: r.lastError,
  }));
  const nameOf = new Map(places.map((p) => [p.slot, `${p.label} · ${p.detail}`]));
  return {
    places, hasPassphrase: !!(await platformPassphrase()), gdriveReady: !!(await gdriveWebClient()),
    runs: (await platformRuns()).map((r) => ({ id: r.id, at: r.startedAt.toISOString(), status: r.status, bytes: r.bytes, place: nameOf.get(r.target) ?? "A place since removed", note: r.error ?? r.checkNote })),
  };
}

const desktopRefuse = () => { if (process.env.APP_RUNTIME === "desktop") throw new AppError("Set this up on the website."); };
const log = async (userId: number, action: string, changes: Record<string, unknown>) =>
  logPlatform(await getControlDb(), { businessId: PLATFORM, userId, entity: "backup_targets", entityId: PLATFORM, action, changes });
const done = () => { revalidatePath("/admin/storage"); };

async function insertPlace(userId: number, values: Omit<typeof s.backupTargets.$inferInsert, "businessId" | "updatedBy">) {
  await (await getControlDb()).insert(s.backupTargets).values({ ...values, businessId: PLATFORM, updatedBy: userId });
}

export const savePlatformPassphrase = superAction({
  schema: z.object({ passphrase: z.string().max(200).nullish() }),
  run: async ({ passphrase }, session) => {
    desktopRefuse();
    const typed = (passphrase ?? "").trim();
    if (typed && typed.length < 12) throw new AppError("At least 12 characters", "passphrase");
    const made = typed ? null : makePassphrase();
    const values = { mode: "key", passphraseSealed: await seal(typed || made!), updatedBy: session.user.id, updatedAt: new Date() };
    await (await getControlDb()).insert(s.backupTargets).values({ businessId: PLATFORM, slot: KEY_SLOT, ...values })
      .onConflictDoUpdate({ target: [s.backupTargets.businessId, s.backupTargets.slot], set: values });
    await log(session.user.id, "passphrase_set", {});
    done();
    return { passphrase: made };
  },
});

export const addPlatformDefaultStore = superAction({
  schema: z.object({}),
  run: async (_i, session) => {
    desktopRefuse();
    if ((await platformPlaces()).some((p) => p.mode === "files")) throw new AppError("The default store is already listed");
    await insertPlace(session.user.id, { slot: "p-files", mode: "files" });
    await log(session.user.id, "place_added", { mode: "files" });
    done();
    return { ok: true };
  },
});

export const addPlatformStore = superAction({
  schema: z.object({
    preset: z.string().max(20), endpoint: z.string().max(300), region: z.string().max(40).nullish(), bucket: z.string().max(63),
    prefix: z.string().max(100).regex(/^[A-Za-z0-9._\-/]*$/, "Letters, digits, dots, dashes and /").nullish(),
    accessKeyId: z.string().max(200), secret: z.string().max(400), pathStyle: z.boolean(),
  }),
  run: async (i, session) => {
    desktopRefuse();
    const c = s3ConfigOf(PLATFORM, i, null);
    const cfg = { endpoint: c.endpoint, region: c.region, bucket: c.bucket, accessKeyId: c.accessKeyId, secret: c.secret, pathStyle: c.pathStyle };
    try { await checkBackupStore(PLATFORM, cfg, i.prefix); } catch (e) { throw new AppError(e instanceof Error ? e.message : String(e)); }
    await insertPlace(session.user.id, {
      slot: `p-${crypto.randomUUID().slice(0, 8)}`, mode: "s3", preset: i.preset, endpoint: cfg.endpoint, region: cfg.region, bucket: cfg.bucket,
      prefix: i.prefix || null, accessKeyId: cfg.accessKeyId, secretSealed: await seal(cfg.secret), pathStyle: cfg.pathStyle,
    });
    await log(session.user.id, "place_added", { mode: "s3", endpoint: cfg.endpoint, bucket: cfg.bucket });
    done();
    return { ok: true };
  },
});

export const removePlatformPlace = superAction({
  schema: z.object({ slot: z.string().max(20) }),
  run: async ({ slot }, session) => {
    if (slot === KEY_SLOT) throw new AppError("Not a place");
    await (await getControlDb()).delete(s.backupTargets).where(and(eq(s.backupTargets.businessId, PLATFORM), eq(s.backupTargets.slot, slot)));
    await log(session.user.id, "place_removed", { slot });
    done();
    return { ok: true };
  },
});

/** Test a saved place: a small file in, then deleted. */
export const testPlatformPlace = superAction({
  schema: z.object({ slot: z.string().max(20) }),
  run: async ({ slot }) => {
    desktopRefuse();
    const row = (await platformPlaces()).find((p) => p.slot === slot);
    if (!row) throw new AppError("No such place");
    const key = `${PLATFORM}/.quikpair-check.txt`;
    try {
      const d = await destOf(PLATFORM, row.slot as Slot, row);
      await d.put(key, new TextEncoder().encode("Quikpair backup check"));
      if (!(await d.get(key))) throw new Error("Saved, but it couldn't be read back");
      await d.del(key);
    } catch (e) { throw new AppError(e instanceof Error ? e.message : String(e)); }
    return { ok: true };
  },
});

export const platformBackupNow = superAction({
  schema: z.object({}),
  run: async (_i, session) => {
    desktopRefuse();
    if (!(await platformPlaces()).length) throw new AppError("Add a place to save it first");
    if (!(await platformPassphrase())) throw new AppError("Set a passphrase first");
    await queuePlatformBackupNow(session.user.id);
    await log(session.user.id, "backup_now", {});
    done();
    return { ok: true };
  },
});
