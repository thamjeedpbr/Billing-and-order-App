import "server-only";
import { and, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "@/lib/db/schema";
import { VIDEO_ENTITIES, type VideoEntity } from "@/lib/db/schema/video";
import { AppError } from "@/lib/errors";
import { can, ForbiddenError, type Session } from "@/lib/auth/session";
import { open, seal } from "@/lib/db/secret-box";
import { platformSettings } from "@/lib/platform-settings";
import { uploadFile, signedUrl, deleteFile } from "@/lib/files/storage";
import { logEvent } from "@/lib/db/log";
import type { Tx } from "./stock";
import { accessToken, deleteYoutube, revokeToken, startResumable, videoOnChannel, type GoogleClient } from "./youtube";
import { STAGES, stageLabel, videoSettings, type VideoSettings } from "./video-config";
import { inMyLocations, myLocationsSql } from "@/lib/auth/locations";

/**
 * Video evidence (docs/30 §4, optional module `video_evidence`). The browser records (MediaRecorder, the info bar drawn
 * on a canvas), asks `startUpload` for a YouTube resumable session (the Google token stays here), PUTs the file
 * straight to YouTube and calls `finishUpload`, which checks the video is on the right channel. Without YouTube the
 * file goes to the file store through `storeUpload`.
 */
type Biz = NonNullable<Session["business"]>;

/** The record must exist in this business (repair job / used device serial / rental). */
async function assertRecord(tx: Tx, session: Session, entity: VideoEntity, entityId: number) {
  const t = entity === "repair_job" ? s.repairJobs : entity === "used_device" ? s.productSerials : s.rentalOrders;
  const [hit] = await tx.select({ id: t.id, locationId: t.locationId }).from(t).where(and(eq(t.id, entityId), eq(t.businessId, session.business!.id))).limit(1);
  if (!hit || !inMyLocations(session, hit.locationId)) throw new AppError("That record was not found"); // also another branch's record
}

/** The shop a video's record belongs to (raw SQL over `video_evidence v`), for branch scoping. */
const RECORD_LOCATION = `(case v.entity when 'repair_job' then (select location_id from repair_jobs where id = v.entity_id)
  when 'used_device' then (select location_id from product_serials where id = v.entity_id) else (select location_id from rental_orders where id = v.entity_id) end)`;

/** Seeing a record's videos also needs the record's own module permission. */
function assertRecordAccess(session: Session, entity: VideoEntity) {
  const ok = entity === "repair_job" ? can(session, "repair.view_all") || can(session, "repair.view_own") || can(session, "repair.view_assigned_only")
    : entity === "used_device" ? can(session, "used_devices.view") : can(session, "rental.view_all") || can(session, "rental.view_own");
  if (!ok) throw new ForbiddenError(entity === "repair_job" ? "repair.view_own" : entity === "used_device" ? "used_devices.view" : "rental.view_own");
}

export type YoutubeCreds = { client: GoogleClient; refreshToken: string; channelId: string | null; channel: "own" | "platform" };

/** The YouTube connection this business uploads to: its own channel, else the platform's; null = not connected. */
export async function youtubeCreds(biz: Pick<Biz, "settings">, v: VideoSettings = videoSettings(biz.settings as Record<string, unknown>)): Promise<YoutubeCreds | null> {
  if (v.channel === "storage") return null;
  const p = await platformSettings(["youtube.client_id", "youtube.client_secret", "youtube.refresh_token", "youtube.channel_id"]);
  if (v.channel === "own") {
    if (!v.own.refreshToken) return null;
    const clientId = v.own.clientId || p["youtube.client_id"];
    const clientSecret = v.own.clientSecret ? await open(v.own.clientSecret).catch(() => null) : p["youtube.client_secret"];
    const refresh = await open(v.own.refreshToken).catch(() => null);
    if (!clientId || !clientSecret || !refresh) return null;
    return { client: { clientId, clientSecret }, refreshToken: refresh, channelId: v.own.channelId || null, channel: "own" };
  }
  if (!p["youtube.client_id"] || !p["youtube.client_secret"] || !p["youtube.refresh_token"]) return null;
  return { client: { clientId: p["youtube.client_id"], clientSecret: p["youtube.client_secret"] }, refreshToken: p["youtube.refresh_token"], channelId: p["youtube.channel_id"], channel: "platform" };
}

/** Videos sent in the last 24 hours against the day's limit. */
export async function sentToday(db: Tx, bid: number, provider: "youtube" | "storage") {
  const [r] = await db.execute<{ n: number }>(sql`select count(*)::int as n from video_evidence where business_id = ${bid} and provider = ${provider} and status <> 'failed' and recorded_at > now() - interval '24 hours'`);
  return Number(r?.n ?? 0);
}

/** Longest video and uploads a day (the platform's limits apply to its channel; a shop's own channel only its own maximum). */
export async function limits(v: VideoSettings, channel: "own" | "platform" | "storage") {
  const p = await platformSettings(["video.max_minutes", "video.uploads_per_day"]);
  const platformMax = Math.max(1, Number(p["video.max_minutes"]) || 5);
  return { maxMinutes: channel === "platform" ? Math.min(v.maxMinutes, platformMax) : v.maxMinutes, perDay: channel === "platform" ? Math.max(1, Number(p["video.uploads_per_day"]) || 20) : 200 };
}

const RECORD_NAME: Record<VideoEntity, string> = { repair_job: "Repair", used_device: "Used device", rental: "Rental" };
async function recordTitle(tx: Tx, bid: number, entity: VideoEntity, id: number) {
  const q = entity === "repair_job" ? sql`select concat_ws(' · ', job_no, nullif(concat_ws(' ', brand, model), '')) as t from repair_jobs where id = ${id} and business_id = ${bid}`
    : entity === "used_device" ? sql`select concat_ws(' · ', serial_number, p.name) as t from product_serials ps join products p on p.id = ps.product_id where ps.id = ${id} and ps.business_id = ${bid}`
    : sql`select rent_no as t from rental_orders where id = ${id} and business_id = ${bid}`;
  const [r] = await tx.execute<{ t: string | null }>(q);
  return r?.t || `${RECORD_NAME[entity]} #${id}`;
}

export const startSchema = z.object({
  entity: z.enum(VIDEO_ENTITIES), entityId: z.coerce.number().int().positive(),
  stage: z.string().regex(/^[a-z_]{1,20}$/), size: z.coerce.number().int().positive(), contentType: z.string().regex(/^video\/[a-z0-9.+-]+(;.*)?$/i, "Not a video"),
  durationSec: z.coerce.number().int().min(0).max(4 * 3600).nullable().default(null), showCustomer: z.boolean().optional(), note: z.string().trim().max(300).default(""),
  /** the row of an earlier try of the same recording: used again instead of a second one */
  retryOf: z.coerce.number().int().positive().nullable().default(null),
});

/** Make the video row and, for YouTube, the upload session the browser sends the file to. */
export async function startUpload(tx: Tx, session: Session, input: z.infer<typeof startSchema>, origin: string) {
  const biz = session.business!;
  const v = videoSettings(biz.settings as Record<string, unknown>);
  if (!v.entities[input.entity]) throw new AppError("Video evidence is off for this kind of record (Settings › Video evidence)");
  assertRecordAccess(session, input.entity);
  await assertRecord(tx, session, input.entity, input.entityId);
  if (!STAGES[input.entity].some((x) => x.key === input.stage) && input.stage !== "other") throw new AppError("Pick the stage", "stage");
  const creds = await youtubeCreds(biz, v);
  const provider = creds ? "youtube" : "storage";
  const lim = await limits(v, creds?.channel ?? "storage");
  if (input.durationSec != null && input.durationSec > lim.maxMinutes * 60 + 5) throw new AppError(`A video can be at most ${lim.maxMinutes} minutes`);
  if (provider === "storage" && input.size > v.storageMaxMb * 1024 * 1024) throw new AppError(`The video is larger than ${v.storageMaxMb} MB — record a shorter one`);
  if (await sentToday(tx, biz.id, provider) >= lim.perDay) throw new AppError(`The limit of ${lim.perDay} videos a day is reached — try again tomorrow`);
  const subject = await recordTitle(tx, biz.id, input.entity, input.entityId);
  const title = `${subject} — ${stageLabel(input.entity, input.stage)}`;
  const old = input.retryOf ? await mine(tx, session, input.retryOf).catch(() => null) : null;
  // the first try did arrive, only its answer was lost
  if (old?.status === "ready") return { id: old.id, provider: old.provider, uploadUrl: null, already: true };
  const again = old && old.entity === input.entity && old.entityId === input.entityId ? old : null;
  const [row] = again ? await tx.update(s.videoEvidence).set({ provider, channel: creds?.channel ?? null, contentType: input.contentType.split(";")[0]!, sizeBytes: input.size, status: "uploading", error: null, updatedAt: new Date() })
    .where(eq(s.videoEvidence.id, again.id)).returning({ id: s.videoEvidence.id }) : await tx.insert(s.videoEvidence).values({
    businessId: biz.id, entity: input.entity, entityId: input.entityId, stage: input.stage, title, provider, channel: creds?.channel ?? null,
    contentType: input.contentType.split(";")[0]!, sizeBytes: input.size, durationSec: input.durationSec, showCustomer: input.showCustomer ?? v.showCustomerDefault, recordedBy: session.user.id,
  }).returning({ id: s.videoEvidence.id });
  if (!creds) return { id: row!.id, provider: "storage" as const, uploadUrl: null, already: false };
  const token = await accessToken(creds.client, creds.refreshToken);
  const uploadUrl = await startResumable(token, { title: `${biz.name} · ${title}`, description: `Video evidence recorded by ${biz.name}${input.note ? ` — ${input.note}` : ""}.`, size: input.size, contentType: input.contentType.split(";")[0]!, origin });
  return { id: row!.id, provider: "youtube" as const, uploadUrl, already: false };
}

async function mine(tx: Tx, session: Session, id: number) {
  const [r] = await tx.select().from(s.videoEvidence).where(and(eq(s.videoEvidence.id, id), eq(s.videoEvidence.businessId, session.business!.id), ne(s.videoEvidence.status, "deleted")));
  if (!r) throw new AppError("Video not found");
  assertRecordAccess(session, r.entity);
  await assertRecord(tx, session, r.entity, r.entityId).catch(() => { throw new AppError("Video not found"); });
  return r;
}

/** After the browser's PUT: YouTube's id, checked on the channel we uploaded to. */
export async function finishUpload(tx: Tx, session: Session, input: { id: number; youtubeId: string | null; error?: string | null }) {
  const r = await mine(tx, session, input.id);
  if (r.status !== "uploading" && r.status !== "failed") return { status: r.status };
  if (!input.youtubeId) {
    await tx.update(s.videoEvidence).set({ status: "failed", error: (input.error ?? "Upload did not finish").slice(0, 300), updatedAt: new Date() }).where(eq(s.videoEvidence.id, r.id));
    return { status: "failed" as const };
  }
  if (r.provider !== "youtube") return { status: r.status };
  const creds = await youtubeCreds(session.business!);
  if (!creds) throw new AppError("YouTube is not connected any more");
  const token = await accessToken(creds.client, creds.refreshToken);
  const v = await videoOnChannel(token, input.youtubeId, creds.channelId);
  if (!v) throw new AppError("That video isn't on the shop's channel");
  await tx.update(s.videoEvidence).set({ youtubeId: v.id, status: "ready", durationSec: v.durationSec ?? r.durationSec, error: null, updatedAt: new Date() }).where(eq(s.videoEvidence.id, r.id));
  await logEvent(tx, { businessId: r.businessId, userId: session.user.id, entity: r.entity, entityId: r.entityId, action: "video_added", changes: { videoId: r.id, stage: r.stage } });
  return { status: "ready" as const };
}

/** The file-store fallback: the file comes through the server (size-capped). */
export async function storeUpload(tx: Tx, session: Session, id: number, file: File) {
  const r = await mine(tx, session, id);
  if (r.provider !== "storage" || r.status === "ready") throw new AppError("This video is already saved");
  const v = videoSettings(session.business!.settings as Record<string, unknown>);
  if (!file.size || file.size > v.storageMaxMb * 1024 * 1024) throw new AppError(`The video is larger than ${v.storageMaxMb} MB`);
  if (!/^video\//.test(file.type)) throw new AppError("Not a video");
  const ext = file.type.includes("mp4") ? "mp4" : "webm";
  const key = `${r.businessId}/video/${r.entity}/${r.entityId}/${r.id}-${Date.now()}.${ext}`;
  await uploadFile("attachments", key, file, file.type);
  await tx.update(s.videoEvidence).set({ storageKey: key, sizeBytes: file.size, status: "ready", updatedAt: new Date() }).where(eq(s.videoEvidence.id, r.id));
  await logEvent(tx, { businessId: r.businessId, userId: session.user.id, entity: r.entity, entityId: r.entityId, action: "video_added", changes: { videoId: r.id, stage: r.stage } });
  return { status: "ready" as const };
}

export type VideoView = { id: number; stage: string; stageLabel: string; title: string; /** a name staff gave it, else "" */ name: string; provider: "youtube" | "storage"; youtubeId: string | null; url: string | null; status: string; showCustomer: boolean; durationSec: number | null; recordedAt: string; by: string | null; error: string | null };

export async function listVideos(db: Tx, session: Session, entity: VideoEntity, entityId: number): Promise<VideoView[]> {
  assertRecordAccess(session, entity);
  const rows = await db.execute<Record<string, unknown>>(sql`select v.*, nullif(trim(concat_ws(' ', u.first_name, u.last_name)), '') as by_name from video_evidence v left join users u on u.id = v.recorded_by
    where v.business_id = ${session.business!.id} and v.entity = ${entity} and v.entity_id = ${entityId} and v.status <> 'deleted' and ${myLocationsSql(session, RECORD_LOCATION)} order by v.recorded_at, v.id`);
  return Promise.all(rows.map((r) => view(r)));
}

const nameOf = (title: string, stage: string) => { const n = title.split(" — ").slice(1).join(" — "); return n === stage ? "" : n; };
async function view(r: Record<string, unknown>): Promise<VideoView> {
  const entity = r.entity as VideoEntity;
  return {
    id: Number(r.id), stage: String(r.stage), stageLabel: stageLabel(entity, String(r.stage)), title: String(r.title), name: nameOf(String(r.title), stageLabel(entity, String(r.stage))), provider: r.provider as "youtube" | "storage",
    youtubeId: (r.youtube_id as string | null) ?? null, url: r.storage_key ? await signedUrl("attachments", String(r.storage_key)).catch(() => null) : null,
    status: String(r.status), showCustomer: !!r.show_customer, durationSec: r.duration_sec == null ? null : Number(r.duration_sec),
    recordedAt: new Date(String(r.recorded_at)).toISOString(), by: (r.by_name as string | null) ?? null, error: (r.error as string | null) ?? null,
  };
}

/** Videos the customer may see (tracking / rental / buy-slip pages; no session — the page's own token was checked). */
export async function customerVideos(db: Tx, businessId: number, entity: VideoEntity, entityId: number, mods: Record<string, unknown> | null | undefined) {
  if (!mods?.video_evidence) return [];
  const rows = await db.execute<Record<string, unknown>>(sql`select * from video_evidence where business_id = ${businessId} and entity = ${entity} and entity_id = ${entityId}
    and status = 'ready' and show_customer order by recorded_at, id limit 10`);
  return Promise.all(rows.map((r) => view(r)));
}

export async function setShowCustomer(tx: Tx, session: Session, id: number, show: boolean) {
  if (!can(session, "video_evidence.share")) throw new ForbiddenError("video_evidence.share");
  const r = await mine(tx, session, id);
  await tx.update(s.videoEvidence).set({ showCustomer: show, updatedAt: new Date() }).where(eq(s.videoEvidence.id, r.id));
  return { show };
}

/** The name staff and the customer see beside the stage ("Scratch on the back"); the title on YouTube stays. */
export async function renameVideo(tx: Tx, session: Session, id: number, name: string) {
  const r = await mine(tx, session, id);
  const base = r.title.split(" — ")[0]!;
  const n = name.trim().replace(/ — /g, " - ").slice(0, 80);
  await tx.update(s.videoEvidence).set({ title: `${base} — ${n || stageLabel(r.entity, r.stage)}`, updatedAt: new Date() }).where(eq(s.videoEvidence.id, r.id));
  return { id: r.id };
}

/** Delete: off YouTube / out of the file store, the row kept as "deleted" (the record's history still says a video was made). */
export async function deleteVideo(tx: Tx, session: Session, id: number) {
  const r = await mine(tx, session, id);
  if (r.provider === "youtube" && r.youtubeId) {
    const creds = await youtubeCreds(session.business!);
    if (creds && creds.channel === r.channel) {
      const ok = await deleteYoutube(await accessToken(creds.client, creds.refreshToken), r.youtubeId).catch(() => false);
      if (!ok) throw new AppError("YouTube didn't delete it — try again");
    }
  }
  if (r.storageKey) await deleteFile("attachments", r.storageKey).catch(() => undefined);
  await tx.update(s.videoEvidence).set({ status: "deleted", updatedAt: new Date() }).where(eq(s.videoEvidence.id, r.id));
  await logEvent(tx, { businessId: r.businessId, userId: session.user.id, entity: r.entity, entityId: r.entityId, action: "video_deleted", changes: { videoId: r.id } });
  return { id: r.id };
}

/** Recent videos for the Video evidence list. */
export async function recentVideos(db: Tx, session: Session, page = 1) {
  // only the kinds of record this user may open, in SQL before the page cut (filtering after it made pages come up short)
  const seen = VIDEO_ENTITIES.filter((e) => { try { assertRecordAccess(session, e); return true; } catch { return false; } });
  const rows = await db.execute<Record<string, unknown>>(sql`select v.*, nullif(trim(concat_ws(' ', u.first_name, u.last_name)), '') as by_name from video_evidence v left join users u on u.id = v.recorded_by
    where v.business_id = ${session.business!.id} and v.status <> 'deleted' and ${myLocationsSql(session, RECORD_LOCATION)}
      and v.entity in ${seen.length ? seen : ["none"]} order by v.recorded_at desc, v.id desc limit 50 offset ${(page - 1) * 50}`);
  return Promise.all(rows.map(async (r) => ({ ...(await view(r)), entity: r.entity as VideoEntity, entityId: Number(r.entity_id) })));
}

/** Housekeeping (`video_housekeep`, daily): uploads that never finished in a day are marked failed. */
export async function videoHousekeep(db: Tx) {
  const r = await db.execute<{ n: number }>(sql`with x as (update video_evidence set status = 'failed', error = coalesce(error, 'The upload never finished'), updated_at = now()
    where status = 'uploading' and recorded_at < now() - interval '1 day' returning 1) select count(*)::int as n from x`);
  return { failed: Number(r[0]?.n ?? 0) };
}

// ───────────────────────────── settings & the shop's own channel ─────────────────────────────
export async function saveVideoSettingsTx(tx: Tx, session: Session, input: { channel: VideoSettings["channel"]; entities: VideoSettings["entities"]; maxMinutes: number; showCustomerDefault: boolean; storageMaxMb: number; clientId: string; clientSecret: string | null }) {
  const biz = session.business!;
  const cur = videoSettings(biz.settings as Record<string, unknown>);
  const secret = input.clientSecret ? await seal(input.clientSecret) : cur.own.clientSecret;
  // a different client means the old refresh token no longer works
  const sameClient = input.clientId.trim() === cur.own.clientId;
  const value: VideoSettings = videoSettings({ video: { ...cur, channel: input.channel, entities: input.entities, maxMinutes: input.maxMinutes, showCustomerDefault: input.showCustomerDefault, storageMaxMb: input.storageMaxMb,
    own: { ...cur.own, clientId: input.clientId.trim(), clientSecret: input.clientId.trim() ? secret : null, ...(sameClient ? {} : { refreshToken: null, channelId: "", channelTitle: "" }) } } });
  await saveVideo(tx, biz.id, value);
  await logEvent(tx, { businessId: biz.id, userId: session.user.id, entity: "business", entityId: biz.id, action: "video_settings", changes: { channel: value.channel } });
  return value;
}

/**
 * After a shop's channel is forgotten here, end the access at Google too. Withdrawing it ends every sign-in of that
 * Google account for the client, so it is left alone when the same channel is also the platform's (all shops' videos).
 */
export async function endGoogleAccess(own: VideoSettings["own"]): Promise<"ended" | "kept" | "failed"> {
  if (!own.refreshToken) return "ended";
  if (!own.clientId && own.channelId && own.channelId === (await platformSettings(["youtube.channel_id"]))["youtube.channel_id"]) return "kept";
  const token = await open(own.refreshToken).catch(() => null);
  return token && await revokeToken(token) ? "ended" : "failed";
}

export async function saveVideo(tx: Tx, bid: number, value: VideoSettings) {
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{video}', ${JSON.stringify(value)}::jsonb), updated_at = now() where id = ${bid}`);
}

/** The newest video per record, for list badges. */
export async function videoCount(db: Tx, bid: number, entity: VideoEntity, entityId: number) {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(s.videoEvidence).where(and(eq(s.videoEvidence.businessId, bid), eq(s.videoEvidence.entity, entity), eq(s.videoEvidence.entityId, entityId), eq(s.videoEvidence.status, "ready")));
  return Number(r?.n ?? 0);
}
