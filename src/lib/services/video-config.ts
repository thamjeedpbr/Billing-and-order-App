/**
 * Settings › Video evidence (docs/30 §4), kept in `businesses.settings.video` (jsonb). Pure: no I/O — the settings
 * screen, the recorder and the service share it. Secrets (the shop's own Google client secret and refresh token) are
 * stored sealed (`v1.…`, lib/db/secret-box.ts) and never sent to the browser.
 */
import type { VideoEntity } from "@/lib/db/schema/video";

/** platform = the app's YouTube channel (Super admin); own = the shop's channel; storage = the file store, no YouTube */
export const VIDEO_CHANNELS = ["platform", "own", "storage"] as const;
export type VideoChannel = (typeof VIDEO_CHANNELS)[number];
export const CHANNEL_LABEL: Record<VideoChannel, string> = { platform: "Our YouTube channel (shared, unlisted)", own: "Your own YouTube channel", storage: "Keep the file here (no YouTube)" };

export const STAGES: Record<VideoEntity, Array<{ key: string; label: string }>> = {
  repair_job: [{ key: "intake", label: "Drop-off (as received)" }, { key: "work", label: "Repair work" }, { key: "qc", label: "QC / testing" }, { key: "delivery", label: "Hand-back" }],
  used_device: [{ key: "buy", label: "Bought (as received)" }, { key: "sell", label: "Sold (as handed over)" }],
  rental: [{ key: "handover", label: "Hand over" }, { key: "return", label: "Return" }],
};
export const ENTITY_LABEL: Record<VideoEntity, string> = { repair_job: "Repair jobs", used_device: "Used devices", rental: "Rentals" };
export const stageLabel = (entity: VideoEntity, key: string) => STAGES[entity].find((s) => s.key === key)?.label ?? (key === "other" ? "Other" : key);

export type VideoSettings = {
  channel: VideoChannel;
  /** the shop's own YouTube connection (channel "own") */
  own: { clientId: string; clientSecret: string | null; refreshToken: string | null; channelId: string; channelTitle: string };
  /** which records offer "Record video" */
  entities: Record<VideoEntity, boolean>;
  maxMinutes: number;
  /** a new video is shown to the customer unless staff untick it */
  showCustomerDefault: boolean;
  /** file store mode: largest file (MB) */
  storageMaxMb: number;
};

export const DEFAULT_VIDEO: VideoSettings = {
  channel: "platform",
  own: { clientId: "", clientSecret: null, refreshToken: null, channelId: "", channelTitle: "" },
  entities: { repair_job: true, used_device: true, rental: true },
  maxMinutes: 5,
  showCustomerDefault: true,
  storageMaxMb: 50,
};

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const sealed = (v: unknown) => (typeof v === "string" && v.startsWith("v1.") ? v : null);
const int = (v: unknown, d: number, lo: number, hi: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

export function videoSettings(settings: Record<string, unknown> | null | undefined): VideoSettings {
  const r = ((settings ?? {}) as { video?: Record<string, unknown> }).video ?? {};
  const own = (r.own ?? {}) as Record<string, unknown>;
  const ent = (r.entities ?? {}) as Record<string, unknown>;
  const d = DEFAULT_VIDEO;
  return {
    channel: (VIDEO_CHANNELS as readonly string[]).includes(String(r.channel)) ? (r.channel as VideoChannel) : d.channel,
    own: { clientId: str(own.clientId, 200), clientSecret: sealed(own.clientSecret), refreshToken: sealed(own.refreshToken), channelId: str(own.channelId, 80), channelTitle: str(own.channelTitle, 200) },
    entities: { repair_job: ent.repair_job !== false, used_device: ent.used_device !== false, rental: ent.rental !== false },
    maxMinutes: int(r.maxMinutes, d.maxMinutes, 1, 60),
    showCustomerDefault: typeof r.showCustomerDefault === "boolean" ? r.showCustomerDefault : d.showCustomerDefault,
    storageMaxMb: int(r.storageMaxMb, d.storageMaxMb, 5, 90),
  };
}

/** The settings without secrets (for the browser). */
export const publicVideoSettings = (v: VideoSettings) => ({ ...v, own: { ...v.own, clientSecret: v.own.clientSecret ? "saved" : null, refreshToken: v.own.refreshToken ? "saved" : null } });

/** youtube-nocookie embed for a video id (customer pages and the staff list). */
export const youtubeEmbed = (id: string) => `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?rel=0&modestbranding=1`;
export const youtubeWatch = (id: string) => `https://youtu.be/${encodeURIComponent(id)}`;
