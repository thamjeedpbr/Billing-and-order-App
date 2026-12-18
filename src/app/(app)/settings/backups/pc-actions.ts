"use server";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { action, AppError } from "@/lib/actions";
import { isDesktop } from "@/lib/runtime";
import type { Session } from "@/lib/auth/session";
import { KEEP_DAYS_CHOICES, KEEP_MONTHLY_CHOICES } from "@/lib/desktop/pc-backup-rules";
import {
  cancelGdriveSignIn, fetchCopy, gdriveSignInState, removePlace, retryCopy, runUploads, savePlace, saveTimes, setPassphrase, startGdriveSignIn, testPlace, type PlaceInput,
} from "@/lib/services/pc-backup";

/** Settings › Backups on a shop PC (docs/38): set times, places off the PC, passphrase, try again. */
const PATH = "/settings/backups";

function pcBusiness(session: Session): number {
  if (!isDesktop() || process.env.DESKTOP_SETUP === "direct") throw new AppError("Only on the desktop app on this PC's own data");
  if (!session.business) throw new AppError("No business");
  return session.business.id;
}

const time = z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "A time like 20:00").nullable().or(z.literal("").transform(() => null));

export const savePcBackupTimes = action({
  schema: z.object({ runAt: time, runAt2: time, onQuit: z.boolean() }),
  permission: "settings.backup",
  run: async (i, session) => { await saveTimes(pcBusiness(session), i, session.user.id); revalidatePath(PATH); return true; },
});

const place = z.object({
  slot: z.number().int().min(1).max(2),
  kind: z.enum(["gdrive", "supabase", "s3", "folder"]),
  preset: z.string().nullish(), endpoint: z.string().max(300).nullish(), projectUrl: z.string().max(300).nullish(), region: z.string().max(60).nullish(),
  bucket: z.string().max(120).nullish(), prefix: z.string().max(200).nullish(), accessKeyId: z.string().max(200).nullish(), secret: z.string().max(400).nullish(),
  pathStyle: z.boolean().optional(), folderPath: z.string().max(1000).nullish(),
  keepDays: z.number().int().refine((n) => (KEEP_DAYS_CHOICES as readonly number[]).includes(n)),
  keepMonthly: z.number().int().refine((n) => (KEEP_MONTHLY_CHOICES as readonly number[]).includes(n)),
});

export const testPcBackupPlace = action({
  schema: place,
  permission: "settings.backup",
  run: async (i, session) => { await testPlace(pcBusiness(session), i as PlaceInput); return true; },
});

export const savePcBackupPlace = action({
  schema: place,
  permission: "settings.backup",
  run: async (i, session) => {
    const bid = pcBusiness(session);
    await savePlace(bid, i as PlaceInput, session.user.id);
    void runUploads(bid).catch(() => {}); // the newest backup goes to the new place now
    revalidatePath(PATH);
    return true;
  },
});

export const removePcBackupPlace = action({
  schema: z.object({ slot: z.number().int().min(1).max(2) }),
  permission: "settings.backup",
  run: async ({ slot }, session) => { await removePlace(pcBusiness(session), slot); revalidatePath(PATH); return true; },
});

/** Turn the passphrase on (made up here, or the user's own) or off. A made-up one comes back once, to be written down. */
export const setPcBackupPassphrase = action({
  schema: z.object({ on: z.boolean(), own: z.string().max(200).nullish() }),
  permission: "settings.backup",
  run: async (i, session) => { const pass = await setPassphrase(pcBusiness(session), i, session.user.id); revalidatePath(PATH); return { passphrase: pass }; },
});

/** Try a copy (or every waiting copy of a place) again now. */
export const retryPcBackup = action({
  schema: z.object({ copyId: z.number().int().positive().optional(), placeId: z.number().int().positive().optional() }),
  permission: "settings.backup",
  run: async (i, session) => {
    const bid = pcBusiness(session);
    await retryCopy(bid, i);
    const r = await runUploads(bid);
    revalidatePath(PATH);
    return r;
  },
});

/** Google Drive (docs/38 §5c): Google's sign-in page for the PC's browser; the page then asks how it went. */
export const startPcGdrive = action({
  schema: z.object({ slot: z.number().int().min(1).max(2), hint: z.string().max(200).nullish() }),
  permission: "settings.backup",
  run: async (i, session) => {
    const h = await headers();
    const origin = `http://${h.get("host") ?? ""}`;
    return { url: await startGdriveSignIn(pcBusiness(session), { slot: i.slot, origin, hint: i.hint }) };
  },
});

export const pcGdriveState = action({
  schema: z.object({}),
  permission: "settings.backup",
  run: async (_i, session) => gdriveSignInState(pcBusiness(session)),
});

export const cancelPcGdrive = action({
  schema: z.object({}),
  permission: "settings.backup",
  run: async (_i, session) => { await cancelGdriveSignIn(pcBusiness(session)); return true; },
});

/** Fetch a copy back from its place; the desktop shell then restores the returned file (docs/38 §14). */
export const fetchPcBackupCopy = action({
  schema: z.object({ copyId: z.number().int().positive() }),
  permission: "settings.backup",
  run: async ({ copyId }, session) => ({ file: await fetchCopy(pcBusiness(session), copyId) }),
});
