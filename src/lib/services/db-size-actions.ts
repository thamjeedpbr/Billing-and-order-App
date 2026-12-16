"use server";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { AppError, superAction } from "@/lib/actions";
import { getControlDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { logPlatform } from "@/lib/db/log";
import { isDesktop } from "@/lib/runtime";
import { checkOwner, saveLimitDefaults, trimLogDatabase, trimMainLog, MB } from "./db-size";
import { CLEANUPS, previewCleanup, runCleanup, type CleanupKey } from "./db-cleanup";

/**
 * Super admin › size limits and cleanup (docs/29 §5a): the defaults, a business's limits, a log database's limit and
 * keep window, Check now, Trim now, Clean up (preview, then remove), Move to a bigger database. Each in the platform log.
 */
const owner = z.coerce.number().int().min(0);
const mb = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().min(10, "At least 10 MB").max(10_000_000).nullable());
const web = () => { if (isDesktop()) throw new AppError("Runs on the website"); };
const note = async (o: number, userId: number | null | undefined, entity: string, action: string, changes: Record<string, unknown>) => {
  await logPlatform(await getControlDb(), { businessId: o, userId: userId ?? null, entity, entityId: o, action, changes });
  revalidatePath("/admin", "layout");
};

export const saveDefaultLimits = superAction({
  schema: z.object({ logLimitMb: mb, logKeepDays: z.coerce.number().int().min(1, "At least 1 day").max(3650), mainLimitMb: mb }),
  run: async (v, session) => {
    web();
    await saveLimitDefaults(v, session.user.id);
    await note(0, session.user.id, "database_limits", "defaults_set", v);
    return v;
  },
});

/** A business's main database limit, and the limit for its log lines while they are in the main database. */
export const saveBusinessLimits = superAction({
  schema: z.object({ businessId: z.coerce.number().int().min(0), limitMb: mb, logLimitMb: mb }),
  run: async ({ businessId, limitMb, logLimitMb }, session) => {
    web();
    const db = await getControlDb();
    await db.insert(s.databaseSizes).values({ businessId, limitMb, logLimitMb }).onConflictDoUpdate({ target: s.databaseSizes.businessId, set: { limitMb, logLimitMb, updatedAt: new Date() } });
    await note(businessId, session.user.id, "database_limits", "set", { limitMb, logLimitMb });
    return { limitMb, logLimitMb };
  },
});

export const saveLogDatabaseLimits = superAction({
  schema: z.object({ owner, limitMb: mb, keepDays: z.coerce.number().int().min(1, "At least 1 day").max(3650), exportBeforeTrim: z.boolean() }),
  run: async ({ owner: o, limitMb, keepDays, exportBeforeTrim }, session) => {
    web();
    const db = await getControlDb();
    const r = await db.update(s.logDatabases).set({ limitMb, keepDays, exportBeforeTrim, updatedAt: new Date() }).where(eq(s.logDatabases.businessId, o)).returning({ o: s.logDatabases.businessId });
    if (!r.length) throw new AppError("No log database");
    await note(o, session.user.id, "log_database", "limits_set", { limitMb, keepDays, exportBeforeTrim });
    return { limitMb, keepDays, exportBeforeTrim };
  },
});

/** Measure now (and trim if over the limit), instead of waiting for the night. */
export const checkSizeNow = superAction({
  schema: z.object({ owner }),
  run: async ({ owner: o }) => {
    web();
    const r = await checkOwner(o);
    revalidatePath("/admin", "layout");
    if (r.error && !r.main) throw new AppError(r.error);
    return { mainMb: r.main ? Math.round(r.main.mainBytes / MB) : null, trimmed: r.trim?.removed ?? [], error: r.error ?? r.trim?.error ?? null };
  },
});

/** Trim now: down to 80% of the limit, whatever the size — still never inside "keep days". */
export const trimLogNow = superAction({
  schema: z.object({ owner, where: z.enum(["log", "main"]) }),
  run: async ({ owner: o, where }) => {
    web();
    const r = where === "log" ? await trimLogDatabase(o, { force: true }) : await trimMainLog(o, { force: true });
    revalidatePath("/admin", "layout");
    if (r.error) throw new AppError(r.error);
    return { removed: r.removed, lines: r.lines, freedMb: Math.round(r.freed / MB), full: r.full, limitMb: r.limitMb };
  },
});

export const cleanupPreview = superAction({
  schema: z.object({ businessId: z.coerce.number().int().min(1) }),
  run: async ({ businessId }) => { web(); return previewCleanup(businessId); },
});

export const cleanupRun = superAction({
  schema: z.object({ businessId: z.coerce.number().int().min(1), keys: z.array(z.enum(["old_log", ...CLEANUPS.map((c) => c.key)] as [CleanupKey, ...CleanupKey[]])).min(1, "Choose what to remove") }),
  run: async ({ businessId, keys }, session) => {
    web();
    const done = await runCleanup(businessId, keys, session.user.id ?? null);
    await note(businessId, session.user.id, "cleanup", "run", done);
    return done;
  },
});

export const moveToBiggerDatabase = superAction({
  schema: z.object({ businessId: z.coerce.number().int().min(1), databaseUrl: z.string().trim().min(10, "Paste the PostgreSQL address"), directUrl: z.string().trim().nullable().default(null) }),
  run: async ({ businessId, databaseUrl, directUrl }) => {
    web();
    await (await import("./offline-move-state")).refuseWhileMoving(businessId);
    const { moveToNewDatabase } = await import("./tenant-move");
    const r = await moveToNewDatabase(businessId, databaseUrl, directUrl || null);
    revalidatePath("/admin", "layout");
    return r;
  },
});
