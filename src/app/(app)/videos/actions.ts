"use server";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action, AppError } from "@/lib/actions";
import { deleteVideo, endGoogleAccess, finishUpload, saveVideoSettingsTx, setShowCustomer, renameVideo, startSchema, startUpload, saveVideo, listVideos } from "@/lib/services/video";
import { VIDEO_ENTITIES } from "@/lib/db/schema/video";
import { VIDEO_CHANNELS, videoSettings } from "@/lib/services/video-config";
import { logEvent } from "@/lib/db/log";

/** Video evidence (docs/30 §4): thin `action()` wrappers — Zod → `video_evidence.*` permission → services/video.ts. */

export const startVideoUpload = action({
  schema: startSchema, permission: "video_evidence.record",
  run: async (input, session) => {
    const h = await headers();
    const origin = h.get("origin") ?? (process.env.APP_URL ?? "").replace(/\/+$/, "");
    const db = await getDb();
    return db.transaction((tx) => startUpload(tx, session, input, origin));
  },
});

export const finishVideoUpload = action({
  schema: z.object({ id: z.coerce.number().int().positive(), youtubeId: z.string().regex(/^[A-Za-z0-9_-]{6,20}$/).nullable(), error: z.string().max(300).nullable().default(null) }),
  permission: "video_evidence.record",
  run: async (input, session) => { const db = await getDb(); return db.transaction((tx) => finishUpload(tx, session, input)); },
});

export const videosOf = action({
  schema: z.object({ entity: z.enum(VIDEO_ENTITIES), entityId: z.coerce.number().int().positive() }), permission: "video_evidence.view",
  run: async ({ entity, entityId }, session) => listVideos(await getDb(), session, entity, entityId),
});

export const setVideoShow = action({
  schema: z.object({ id: z.coerce.number().int().positive(), show: z.boolean() }), permission: "video_evidence.view",
  run: async ({ id, show }, session) => { const db = await getDb(); return db.transaction((tx) => setShowCustomer(tx, session, id, show)); },
});

export const nameVideo = action({
  schema: z.object({ id: z.coerce.number().int().positive(), name: z.string().trim().max(80).default("") }), permission: "video_evidence.record",
  run: async ({ id, name }, session) => { const db = await getDb(); return db.transaction((tx) => renameVideo(tx, session, id, name)); },
});

export const removeVideo = action({
  schema: z.object({ id: z.coerce.number().int().positive() }), permission: "video_evidence.delete",
  run: async ({ id }, session) => { const db = await getDb(); const r = await db.transaction((tx) => deleteVideo(tx, session, id)); revalidatePath("/videos"); return r; },
});

export const saveVideoSettings = action({
  schema: z.object({
    channel: z.enum(VIDEO_CHANNELS), entities: z.object({ repair_job: z.boolean(), used_device: z.boolean(), rental: z.boolean() }),
    maxMinutes: z.coerce.number().int().min(1).max(60), showCustomerDefault: z.boolean(), storageMaxMb: z.coerce.number().int().min(5).max(90),
    clientId: z.string().trim().max(200).default(""), clientSecret: z.preprocess((v) => (v === "" ? null : v), z.string().trim().max(200).nullable()).default(null),
  }),
  permission: "video_evidence.settings",
  run: async (input, session) => {
    if (input.clientId && !/\.apps\.googleusercontent\.com$/.test(input.clientId)) throw new AppError("The client ID ends in .apps.googleusercontent.com", "clientId");
    const db = await getDb();
    await db.transaction((tx) => saveVideoSettingsTx(tx, session, input));
    revalidatePath("/settings/video-evidence");
    return { ok: true };
  },
});

export const disconnectChannel = action({
  schema: z.object({}), permission: "video_evidence.settings",
  run: async (_i, session) => {
    const v = videoSettings(session.business!.settings as Record<string, unknown>);
    const db = await getDb();
    await db.transaction(async (tx) => {
      await saveVideo(tx, session.business!.id, { ...v, channel: v.channel === "own" ? "platform" : v.channel, own: { ...v.own, refreshToken: null, channelId: "", channelTitle: "" } });
      await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "business", entityId: session.business!.id, action: "video_channel_disconnected" });
    });
    const google = await endGoogleAccess(v.own);
    revalidatePath("/settings/video-evidence");
    return { google };
  },
});

