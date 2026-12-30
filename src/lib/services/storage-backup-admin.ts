"use server";
import { and, desc, eq, gt, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AppError, superAction } from "@/lib/actions";
import { requireSuperAdmin } from "@/lib/auth/session";
import { getControlDb, schema as s } from "@/lib/db/client";
import { logPlatform } from "@/lib/db/log";
import { seal } from "@/lib/db/secret-box";
import { checkBackupStore, destOf, folderOf, makePassphrase, presetLabel, refOf, s3OfRow, targetRows, type Slot } from "@/lib/files/backup-store";
import { checkStore, configForTest, retryCopy, s3ConfigOf, saveStorage, stopCopy, storageView, type StorageView } from "@/lib/files/manage";
import { STORAGE_PRESETS } from "@/lib/files/presets";
import { gdriveWebClient } from "@/lib/files/gdrive-web";
import { resolveStorage } from "@/lib/files/config";
import {
  backupLinkOf, backupPolicy, backupRunsOf, KEEP_CHOICES, KEEP_MONTHLY_CHOICES, monthlyIds, queueBackupCheck, queueBackupNow, RUN_AT_RE, setBackupSettings, type BackupPolicy,
} from "./backups";

/**
 * docs/31 §A2 — Super admin › Businesses › (business) › Storage & backup: the business's file store (and whether the
 * business may change it), where its backups go (a second copy, encryption), when they run and how long they're kept.
 * Super admin only; every change goes to the platform's activity log. Secrets and passphrases never leave the server
 * sealed or not, except a passphrase made here, shown once.
 */
const bizId = z.number().int().positive();
const desktopRefuse = () => { if (process.env.APP_RUNTIME === "desktop") throw new AppError("Storage and backups are set up on the website."); };

async function mustExist(bid: number) {
  const [b] = await (await getControlDb()).select({ id: s.businesses.id, tz: s.businesses.timeZone }).from(s.businesses).where(eq(s.businesses.id, bid));
  if (!b) throw new AppError("No such business");
  return b;
}
const log = async (userId: number, bid: number, entity: string, action: string, changes: Record<string, unknown>) =>
  logPlatform(await getControlDb(), { businessId: bid, userId, entity, entityId: bid, action, changes });
const refresh = (bid: number) => { revalidatePath(`/admin/businesses/${bid}`); revalidatePath("/admin/storage"); };

// ───────────────────────────── the view ─────────────────────────────
export type TargetView = {
  slot: Slot; mode: "files" | "s3" | "gdrive"; preset: string | null; endpoint: string | null; region: string | null; bucket: string | null; prefix: string | null;
  accessKeyId: string | null; secretSaved: boolean; pathStyle: boolean; encrypted: boolean; label: string; lastOkAt: string | null; lastError: string | null;
};
export type AdminRunView = {
  id: number; at: string; status: string; bytes: number | null; error: string | null; manual: boolean; target: Slot; monthly: boolean;
  encrypted: boolean; checkedAt: string | null; checkOk: boolean | null; checkNote: string | null; elsewhere: boolean;
};
export type StorageBackupView = {
  businessId: number; timeZone: string; storage: StorageView; locked: boolean; targets: TargetView[]; policy: BackupPolicy; runs: AdminRunView[];
  lastCheck: { at: string; ok: boolean; note: string | null } | null;
  /** the website's Google client is filled in (Super admin › Google Drive backups) */
  gdriveReady: boolean;
};

export async function adminStorageBackupView(bid: number): Promise<StorageBackupView> {
  await requireSuperAdmin();
  const b = await mustExist(bid);
  const db = await getControlDb();
  const [storage, [cfg], rows, policy, runs] = await Promise.all([
    storageView(bid), db.select({ locked: s.storageConfigs.lockedByAdmin }).from(s.storageConfigs).where(eq(s.storageConfigs.businessId, bid)),
    targetRows(bid), backupPolicy(bid), backupRunsOf(bid, 120),
  ]);
  const view = (slot: Slot): TargetView | null => {
    const r = rows.find((x) => x.slot === slot);
    if (!r) return slot === "primary" ? { slot, mode: "files", preset: null, endpoint: null, region: null, bucket: null, prefix: null, accessKeyId: null, secretSaved: false, pathStyle: true, encrypted: false, label: "The business's file store", lastOkAt: null, lastError: null } : null;
    return {
      slot, mode: r.mode === "s3" || r.mode === "gdrive" ? r.mode : "files", preset: r.preset, endpoint: r.endpoint, region: r.region, bucket: r.bucket, prefix: r.prefix, accessKeyId: r.accessKeyId,
      secretSaved: !!r.secretSealed, pathStyle: r.pathStyle, encrypted: !!r.passphraseSealed,
      label: r.mode === "gdrive" ? "Google Drive" : r.mode === "s3" ? `${presetLabel(r.preset)} · ${r.bucket}/${folderOf(r.prefix)}` : "The business's file store",
      lastOkAt: r.lastOkAt?.toISOString() ?? null, lastError: r.lastError,
    };
  };
  const refs = { primary: refOf(rows.find((x) => x.slot === "primary")), secondary: rows.some((x) => x.slot === "secondary") ? refOf(rows.find((x) => x.slot === "secondary")) : null };
  const monthly = monthlyIds(runs, b.tz);
  const checked = runs.filter((r) => r.checkedAt).sort((a, c) => c.checkedAt!.getTime() - a.checkedAt!.getTime())[0];
  return {
    businessId: bid, timeZone: b.tz, gdriveReady: !!(await gdriveWebClient()), storage, locked: !!cfg?.locked, policy,
    targets: [view("primary"), view("secondary")].filter((t): t is TargetView => !!t),
    runs: runs.map((r) => ({
      id: r.id, at: r.startedAt.toISOString(), status: r.status, bytes: r.bytes, error: r.error, manual: r.manual, target: r.target === "secondary" ? "secondary" : "primary",
      monthly: monthly.has(r.id), encrypted: r.encrypted, checkedAt: r.checkedAt?.toISOString() ?? null, checkOk: r.checkOk, checkNote: r.checkNote,
      elsewhere: r.status === "ok" && (r.targetRef ?? "files") !== (refs[r.target === "secondary" ? "secondary" : "primary"] ?? "-"),
    })),
    lastCheck: checked ? { at: checked.checkedAt!.toISOString(), ok: !!checked.checkOk, note: checked.checkNote } : null,
  };
}

// ───────────────────────────── file storage ─────────────────────────────
const storageInput = z.object({
  businessId: bizId,
  provider: z.enum(["platform", "s3"]),
  preset: z.string().max(20).nullish(),
  endpoint: z.string().max(300).nullish(),
  region: z.string().max(40).nullish(),
  bucket: z.string().max(63).nullish(),
  accessKeyId: z.string().max(200).nullish(),
  secret: z.string().max(400).nullish(),
  pathStyle: z.boolean().optional(),
});

export const adminSaveStorage = superAction({
  schema: storageInput,
  run: async ({ businessId, ...i }, session) => {
    desktopRefuse();
    await mustExist(businessId);
    const r = await saveStorage(businessId, i, session.user.id);
    await log(session.user.id, businessId, "storage_configs", "updated", { provider: i.provider, preset: i.preset ?? null, endpoint: i.endpoint ?? null, bucket: i.bucket ?? null, moved: r.moved, by: "super_admin" });
    refresh(businessId);
    return r;
  },
});

export const adminTestStorage = superAction({
  schema: storageInput,
  run: async ({ businessId, ...i }) => { desktopRefuse(); await checkStore(businessId, await configForTest(businessId, i)); return { ok: true }; },
});

export const adminRetryCopy = superAction({ schema: z.object({ businessId: bizId }), run: async ({ businessId }) => { await retryCopy(businessId); refresh(businessId); return { ok: true }; } });
export const adminStopCopy = superAction({
  schema: z.object({ businessId: bizId }),
  run: async ({ businessId }, session) => { await stopCopy(businessId); await log(session.user.id, businessId, "storage_configs", "copy_stopped", {}); refresh(businessId); return { ok: true }; },
});

/** "Managed by you": the business sees its storage and backups in Settings, read only. */
export const adminSetStorageLock = superAction({
  schema: z.object({ businessId: bizId, locked: z.boolean() }),
  run: async ({ businessId, locked }, session) => {
    await mustExist(businessId);
    const db = await getControlDb();
    // no row yet = the platform default: a 'platform' row holds the lock
    await db.insert(s.storageConfigs).values({ businessId, provider: "platform", lockedByAdmin: locked, updatedBy: session.user.id })
      .onConflictDoUpdate({ target: s.storageConfigs.businessId, set: { lockedByAdmin: locked, updatedBy: session.user.id, updatedAt: new Date() } });
    await log(session.user.id, businessId, "storage_configs", locked ? "locked" : "unlocked", {});
    refresh(businessId);
    return { ok: true };
  },
});

// ───────────────────────────── backup destinations ─────────────────────────────
const targetInput = z.object({
  businessId: bizId,
  slot: z.enum(["primary", "secondary"]),
  mode: z.enum(["files", "s3", "gdrive"]),
  preset: z.string().max(20).nullish(),
  endpoint: z.string().max(300).nullish(),
  region: z.string().max(40).nullish(),
  bucket: z.string().max(63).nullish(),
  prefix: z.string().max(100).regex(/^[A-Za-z0-9._\-/]*$/, "Letters, digits, dots, dashes and /").nullish(),
  accessKeyId: z.string().max(200).nullish(),
  secret: z.string().max(400).nullish(),
  pathStyle: z.boolean().optional(),
  encrypt: z.boolean(),
  /** blank = keep the saved one (or make one, when there is none) */
  passphrase: z.string().max(200).nullish(),
});

async function targetValues(i: z.infer<typeof targetInput>) {
  const rows = await targetRows(i.businessId);
  const row = rows.find((r) => r.slot === i.slot);
  if (i.slot === "secondary" && i.mode === "files") throw new AppError("A second copy goes to a store of its own", "mode");
  if (i.mode === "gdrive" && (i.slot !== "secondary" || row?.mode !== "gdrive")) throw new AppError("Sign in with Google first", "mode");
  let s3: Awaited<ReturnType<typeof s3OfRow>> | null = null;
  if (i.mode === "s3") {
    const saved = row?.mode === "s3" && row.secretSealed ? await s3OfRow(row) : null;
    const c = s3ConfigOf(i.businessId, i, saved ? { accessKeyId: saved.accessKeyId, secret: saved.secret } : null);
    s3 = { endpoint: c.endpoint, region: c.region, bucket: c.bucket, accessKeyId: c.accessKeyId, secret: c.secret, pathStyle: c.pathStyle };
  }
  let pass = (i.passphrase ?? "").trim();
  let made: string | null = null;
  if (i.encrypt && pass && pass.length < 12) throw new AppError("At least 12 characters", "passphrase");
  if (i.encrypt && !pass && !row?.passphraseSealed) { pass = made = makePassphrase(); }
  const passphraseSealed = !i.encrypt ? null : pass ? await seal(pass) : row!.passphraseSealed;
  return { row, s3, passphraseSealed, made, newPass: i.encrypt && !!pass };
}

/** Is the folder still there, with the sign-in still allowed? */
async function checkGdriveCopy(bid: number) {
  const dest = await destOf(bid, "secondary", (await targetRows(bid)).find((r) => r.slot === "secondary"));
  const key = `${bid}/.quikpair-check.txt`;
  try { await dest.put(key, new TextEncoder().encode("Quikpair backup check")); await dest.del(key); }
  catch (e) { throw new AppError(e instanceof Error ? e.message : String(e)); }
}

/** Test only: the store the form describes. */
export const adminTestBackupTarget = superAction({
  schema: targetInput,
  run: async (i) => {
    desktopRefuse();
    const { s3 } = await targetValues({ ...i, encrypt: false });
    if (i.mode === "gdrive") { await checkGdriveCopy(i.businessId); return { ok: true }; }
    if (!s3) return { ok: true }; // the file store: tested on its own box
    try { await checkBackupStore(i.businessId, s3, i.prefix); } catch (e) { throw new AppError(e instanceof Error ? e.message : String(e)); }
    return { ok: true };
  },
});

export const adminSaveBackupTarget = superAction({
  schema: targetInput,
  run: async (i, session) => {
    desktopRefuse();
    await mustExist(i.businessId);
    const { row, s3, passphraseSealed, made, newPass } = await targetValues(i);
    if (s3) { try { await checkBackupStore(i.businessId, s3, i.prefix); } catch (e) { throw new AppError(e instanceof Error ? e.message : String(e)); } }
    const db = await getControlDb();
    const where = and(eq(s.backupTargets.businessId, i.businessId), eq(s.backupTargets.slot, i.slot));
    if (i.mode === "gdrive") {
      // the sign-in stays as it is (gdrive-connect.ts): only the encryption changes here
      await db.update(s.backupTargets).set({ passphraseSealed, lastError: null, updatedBy: session.user.id, updatedAt: new Date() }).where(where);
    } else if (i.slot === "primary" && i.mode === "files" && !passphraseSealed) {
      await db.delete(s.backupTargets).where(where); // the file store, not encrypted: today's behaviour, no row
    } else {
      const preset = s3 ? (STORAGE_PRESETS.some((p) => p.key === i.preset) ? i.preset! : "other") : null;
      const values = {
        mode: i.mode, preset, endpoint: s3?.endpoint ?? null, region: s3?.region ?? null, bucket: s3?.bucket ?? null,
        prefix: s3 ? (i.prefix ?? "").trim().replace(/^\/+|\/+$/g, "") || null : null, accessKeyId: s3?.accessKeyId ?? null,
        secretSealed: s3 ? await seal(s3.secret) : null, pathStyle: s3?.pathStyle ?? true, passphraseSealed, lastError: null, updatedBy: session.user.id, updatedAt: new Date(),
      };
      await db.insert(s.backupTargets).values({ businessId: i.businessId, slot: i.slot, ...values }).onConflictDoUpdate({ target: [s.backupTargets.businessId, s.backupTargets.slot], set: values });
    }
    await log(session.user.id, i.businessId, "backup_targets", "updated", { slot: i.slot, mode: i.mode, preset: i.preset ?? null, endpoint: s3?.endpoint ?? null, bucket: s3?.bucket ?? row?.prefix ?? null, prefix: i.prefix ?? null, encrypted: !!passphraseSealed, passphraseChanged: newPass });
    refresh(i.businessId);
    return { passphrase: made };
  },
});

export const adminRemoveBackupTarget = superAction({
  schema: z.object({ businessId: bizId, slot: z.enum(["primary", "secondary"]) }),
  run: async ({ businessId, slot }, session) => {
    await (await getControlDb()).delete(s.backupTargets).where(and(eq(s.backupTargets.businessId, businessId), eq(s.backupTargets.slot, slot)));
    await log(session.user.id, businessId, "backup_targets", "removed", { slot });
    refresh(businessId);
    return { ok: true };
  },
});

// ───────────────────────────── schedule, runs ─────────────────────────────
export const adminSaveBackupSchedule = superAction({
  schema: z.object({
    businessId: bizId, enabled: z.boolean(),
    runAt: z.string().regex(RUN_AT_RE, "A time like 02:00").nullable(),
    keepDays: z.number().int().refine((n) => (KEEP_CHOICES as readonly number[]).includes(n), "Pick one of the choices").nullable(),
    keepMonthly: z.number().int().refine((n) => (KEEP_MONTHLY_CHOICES as readonly number[]).includes(n), "Pick one of the choices").nullable(),
  }),
  run: async ({ businessId, ...v }, session) => {
    await mustExist(businessId);
    await setBackupSettings(businessId, v, session.user.id);
    await log(session.user.id, businessId, "backup_settings", "updated", v);
    refresh(businessId);
    return { ok: true };
  },
});

export const adminBackupNow = superAction({
  schema: z.object({ businessId: bizId }),
  run: async ({ businessId }, session) => {
    desktopRefuse();
    await mustExist(businessId);
    const [t] = await (await getControlDb()).select({ kind: s.tenantDatabases.kind }).from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, businessId));
    if (t?.kind === "offline") throw new AppError("This business keeps its data on its own PCs — it backs up from the desktop app");
    await queueBackupNow(businessId, session.user.id);
    await log(session.user.id, businessId, "backup_runs", "backup_now", {});
    return { ok: true };
  },
});

async function runOf(id: number) {
  const [r] = await (await getControlDb()).select().from(s.backupRuns).where(eq(s.backupRuns.id, id));
  if (!r || r.status !== "ok" || !r.key) throw new AppError("That backup isn't there any more");
  return r;
}

/** Check a copy (in the background): fetched, opened, read through, compared with what it held when made. */
export const adminCheckBackup = superAction({
  schema: z.object({ runId: z.number().int().positive().optional(), businessId: bizId }),
  run: async ({ runId, businessId }, session) => {
    desktopRefuse();
    let id = runId;
    if (!id) {
      const [latest] = await (await getControlDb()).select({ id: s.backupRuns.id }).from(s.backupRuns)
        .where(and(eq(s.backupRuns.businessId, businessId), eq(s.backupRuns.status, "ok"))).orderBy(desc(s.backupRuns.startedAt)).limit(1);
      if (!latest) throw new AppError("There is no backup to check yet");
      id = latest.id;
    }
    const r = await runOf(id);
    if (r.businessId !== businessId) throw new AppError("That backup isn't there any more");
    await queueBackupCheck(businessId, id);
    await log(session.user.id, businessId, "backup_runs", "check", { runId: id });
    return { runId: id };
  },
});

export const adminBackupDownload = superAction({
  schema: z.object({ runId: z.number().int().positive() }),
  run: async ({ runId }, session) => {
    const r = await runOf(runId);
    await log(session.user.id, r.businessId, "backup_runs", "downloaded", { runId });
    // opened by the server: with its passphrase, or because Google Drive gives no download link
    if (r.encrypted || r.targetRef?.startsWith("gdrive:")) return { url: `/api/admin/backups/${runId}` };
    try { return { url: await backupLinkOf(r) }; } catch (e) { throw new AppError(e instanceof Error ? e.message : String(e)); }
  },
});

// ───────────────────────────── Super admin › Storage: every business ─────────────────────────────
export type StorageOverviewRow = {
  id: number; name: string; offline: boolean; files: string; filesOwn: boolean; copying: boolean; bytes: number | null;
  backups: string; encrypted: boolean; secondary: boolean; last: { primary: string | null; secondary: string | null }; keep: string; locked: boolean;
};

export async function storageBackupOverview(): Promise<StorageOverviewRow[]> {
  await requireSuperAdmin();
  const db = await getControlDb();
  const since = new Date(Date.now() - 30 * 3_600_000);
  const [biz, cfgs, targets, settings, runs, offline] = await Promise.all([
    db.select({ id: s.businesses.id, name: s.businesses.name }).from(s.businesses).orderBy(s.businesses.name),
    db.select().from(s.storageConfigs).where(ne(s.storageConfigs.businessId, 0)),
    db.select().from(s.backupTargets),
    db.select().from(s.backupSettings),
    db.select({ bid: s.backupRuns.businessId, target: s.backupRuns.target, status: s.backupRuns.status, at: s.backupRuns.startedAt, bytes: s.backupRuns.bytes })
      .from(s.backupRuns).where(gt(s.backupRuns.startedAt, since)).orderBy(desc(s.backupRuns.startedAt)),
    db.select({ id: s.tenantDatabases.businessId }).from(s.tenantDatabases).where(eq(s.tenantDatabases.kind, "offline")),
  ]);
  const platformSettings = settings.find((x) => x.businessId === 0);
  const off = new Set(offline.map((o) => o.id));
  return biz.map((b) => {
    const cfg = cfgs.find((c) => c.businessId === b.id);
    const own = !!cfg && cfg.provider === "s3";
    const t = targets.filter((x) => x.businessId === b.id);
    const prim = t.find((x) => x.slot === "primary");
    const sec = t.find((x) => x.slot === "secondary");
    const st = settings.find((x) => x.businessId === b.id);
    const lastOf = (slot: string) => runs.find((r) => r.bid === b.id && r.target === slot)?.status ?? null;
    const lastOk = runs.find((r) => r.bid === b.id && r.target === "primary" && r.status === "ok");
    const keepDays = st?.keepDays ?? platformSettings?.keepDays ?? 30;
    const keepMonthly = st?.keepMonthly ?? platformSettings?.keepMonthly ?? 0;
    const where = (row: typeof prim) => (!row || row.mode === "files" ? "Same as files" : presetLabel(row.preset));
    return {
      id: b.id, name: b.name, offline: off.has(b.id),
      files: own ? `${presetLabel(cfg!.preset)}` : "Platform default", filesOwn: own, copying: !!cfg?.previousSealed, bytes: lastOk?.bytes ?? null,
      backups: sec ? `${where(prim)} + ${presetLabel(sec.preset)}` : where(prim), encrypted: !!(prim?.passphraseSealed || sec?.passphraseSealed), secondary: !!sec,
      last: { primary: lastOf("primary"), secondary: sec ? lastOf("secondary") : null },
      keep: keepMonthly ? `${keepDays} d + ${keepMonthly} m` : `${keepDays} d`, locked: !!cfg?.lockedByAdmin,
    };
  });
}

/** Where the platform's default store is, for the overview's header. */
export async function platformStoreLabel(): Promise<string> {
  await requireSuperAdmin();
  const r = await resolveStorage(0);
  if (r.config.kind === "supabase") return "Supabase Storage (this server's project)";
  return `S3-compatible · ${r.config.bucket}`;
}
