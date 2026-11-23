"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AppError, superAction } from "@/lib/actions";
import { getControlDb } from "@/lib/db/client";
import { logPlatform } from "@/lib/db/log";
import { isDesktop } from "@/lib/runtime";
import {
  checkLogDatabase, copyMainLogToLogDb, copyOldLogDatabase, migrateLogDb, moveLogBackToMain, moveWaitingNow, removeLogDatabase, setupLogDatabase,
  skipOldLogCopy, stopLogDatabase, updateAllBehind,
} from "./log-databases";

/**
 * Super admin › Log database (docs/29 §5): set up, test, update, stop, start again, move waiting lines, copy the
 * older lines across, remove. Owner = a business id, or 0 = the platform. Each step is in the platform log — hosts
 * only, never an address (it carries the password).
 */
const owner = z.coerce.number().int().min(0);
const url = z.string().trim().min(10, "Paste the PostgreSQL address");
const web = () => { if (isDesktop()) throw new AppError("Runs on the website"); };
const done = async (o: number, userId: number, action: string, changes: Record<string, unknown> = {}) => {
  await logPlatform(await getControlDb(), { businessId: o, userId, entity: "log_database", entityId: o, action, changes });
  revalidatePath("/admin", "layout");
};
const fail = (e: unknown) => { throw new AppError(e instanceof Error ? e.message : String(e)); };

export const testLogDatabase = superAction({
  schema: z.object({ owner, databaseUrl: url }),
  run: async ({ owner: o, databaseUrl }) => {
    web();
    const c = await checkLogDatabase(databaseUrl, o);
    if (!c.ok) throw new AppError(c.error, "databaseUrl");
    return { host: c.host, version: c.version, fresh: c.fresh };
  },
});

/** First set-up, or a new address (the same log moved, or a fresh database: the old one's lines then stay there). */
export const setUpLogDatabase = superAction({
  schema: z.object({ owner, databaseUrl: url }),
  run: async ({ owner: o, databaseUrl }, session) => {
    web();
    const r = await setupLogDatabase(o, databaseUrl);
    if (!r.ok) throw new AppError(r.error, "databaseUrl");
    const host = new URL(databaseUrl).host;
    await done(o, session.user.id, "set_up", { host, version: r.version });
    // a new, empty database in place of one that held the log: start copying the old lines across now (more runs from the box)
    let copy: { copied: number; left: number; done: boolean } | null = null;
    try { copy = await copyOldLogDatabase(o); } catch { /* shown in the box, with Copy the rest */ }
    if (copy?.copied) await done(o, session.user.id, copy.done ? "old_log_copied" : "old_log_copying", { copied: copy.copied, left: copy.left });
    return { host, version: r.version, copy };
  },
});

export const updateLogDatabase = superAction({
  schema: z.object({ owner }),
  run: async ({ owner: o }, session) => {
    web();
    const r = await migrateLogDb(o);
    await done(o, session.user.id, r.ok ? "updated" : "update_failed", r.ok ? { version: r.version } : { error: r.error });
    if (!r.ok) throw new AppError(`Update failed: ${r.error}`);
    return { version: r.version };
  },
});

export const stopUsingLogDatabase = superAction({
  schema: z.object({ owner }),
  run: async ({ owner: o }, session) => {
    web();
    await stopLogDatabase(o);
    await done(o, session.user.id, "stopped");
    return { stopped: true };
  },
});

/** Start again after Stop (or after "needs attention" is fixed): brings it up to date, then marks it ready. */
export const startLogDatabase = superAction({
  schema: z.object({ owner }),
  run: async ({ owner: o }, session) => {
    web();
    const r = await migrateLogDb(o);
    if (!r.ok) throw new AppError(`Couldn't start it: ${r.error}`);
    await done(o, session.user.id, "started", { version: r.version });
    return { version: r.version };
  },
});

export const moveWaitingLogLines = superAction({
  schema: z.object({ owner }),
  run: async ({ owner: o }) => {
    web();
    try { return await moveWaitingNow(o); } catch (e) { return fail(e); }
  },
});

export const copyOlderLogLines = superAction({
  schema: z.object({ owner }),
  run: async ({ owner: o }, session) => {
    web();
    let r: { moved: number; left: number };
    try { r = await copyMainLogToLogDb(o); } catch (e) { return fail(e); }
    if (r.moved) await done(o, session.user.id, "older_lines_copied", r);
    return r;
  },
});

export const forgetLogDatabase = superAction({
  schema: z.object({ owner }),
  run: async ({ owner: o }, session) => {
    web();
    try { await removeLogDatabase(o); } catch (e) { return fail(e); }
    await done(o, session.user.id, "removed");
    return { removed: true };
  },
});

/** After a change of address: copy the rest of the previous log database's lines across. */
export const copyOldLogLines = superAction({
  schema: z.object({ owner }),
  run: async ({ owner: o }, session) => {
    web();
    let r: { copied: number; left: number; done: boolean };
    try { r = await copyOldLogDatabase(o); } catch (e) { return fail(e); }
    if (r.copied) await done(o, session.user.id, r.done ? "old_log_copied" : "old_log_copying", r);
    revalidatePath("/admin", "layout");
    return r;
  },
});

/** After a change of address: leave the previous log database's lines where they are. */
export const skipOldLogLines = superAction({
  schema: z.object({ owner }),
  run: async ({ owner: o }, session) => {
    web();
    await skipOldLogCopy(o);
    await done(o, session.user.id, "old_log_left");
    return { skipped: true };
  },
});

/** After Stop: move the log database's lines back into the main database. */
export const moveLogLinesBack = superAction({
  schema: z.object({ owner }),
  run: async ({ owner: o }, session) => {
    web();
    let r: { moved: number; left: number };
    try { r = await moveLogBackToMain(o); } catch (e) { return fail(e); }
    if (r.moved) await done(o, session.user.id, "lines_moved_back", r);
    return r;
  },
});

/** Databases › Update all behind: every log and main database behind this build. */
export const updateAllDatabases = superAction({
  schema: z.object({}),
  run: async (_v, session) => {
    web();
    const r = await updateAllBehind();
    const failed = [...r.log, ...r.main].filter((x) => !x.ok).length;
    if (r.log.length || r.main.length) {
      await logPlatform(await getControlDb(), { businessId: 0, userId: session.user.id, entity: "database_limits", entityId: 0, action: "updated_all", changes: { log: r.log.length, main: r.main.length, failed } });
    }
    revalidatePath("/admin", "layout");
    return { log: r.log.length, main: r.main.length, failed };
  },
});
