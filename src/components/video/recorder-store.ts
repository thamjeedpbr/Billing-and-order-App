"use client";
import { useSyncExternalStore } from "react";
import { finishVideoUpload, startVideoUpload } from "@/app/(app)/videos/actions";
import type { VideoEntity } from "@/lib/db/schema/video";
import { box, type Kept, type VideoCtx } from "./video-box";
import { bitrateFor, toStore, toYoutube } from "./video-upload";

/**
 * The recorder (docs/30 §4) — one per browser tab, outside React, so a recording and its upload carry on while staff move
 * to another screen. `VideoDock` (in the app shell) draws it: the camera sheet, the small "REC" pill, the uploads.
 * The camera goes into a canvas with the info bar (shop · record · stage · staff · running clock), recorded from there, so
 * the bar is part of the video (no ffmpeg on the server).
 */
export type Target = { entity: VideoEntity; entityId: number; stage: string; stageLabel: string; ctx: VideoCtx; tz: string | null };
export type Upload = { key: string; entity: VideoEntity; entityId: number; subject: string; scope: string; status: "waiting" | "sending" | "failed"; pct: number; error: string | null; size: number; kept: Kept };
export type RecState = {
  target: Target | null; /** the camera sheet is on screen (else the pill) */ open: boolean;
  phase: "off" | "starting" | "ready" | "rec" | "paused" | "done"; secs: number; bytes: number; error: string | null;
  /** why there is no sound */ noMic: boolean; muted: boolean; cams: MediaDeviceInfo[]; mics: MediaDeviceInfo[]; cam: string; mic: string; facing: "environment" | "user";
  result: { blob: Blob; url: string; sec: number } | null; ended: string | null;
  uploads: Upload[]; /** goes up when a video is saved: the record's page reloads its list */ saved: number;
};
const NONE: RecState = { target: null, open: false, phase: "off", secs: 0, bytes: 0, error: null, noMic: false, muted: false, cams: [], mics: [], cam: "", mic: "", facing: "environment", result: null, ended: null, uploads: [], saved: 0 };
let st = NONE;
const subs = new Set<() => void>();
const set = (p: Partial<RecState>) => { st = { ...st, ...p }; subs.forEach((f) => f()); };
export const useRecorder = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => st, () => NONE);

// what is not for drawing
let video: HTMLVideoElement | null = null, canvas: HTMLCanvasElement | null = null, stream: MediaStream | null = null, rec: MediaRecorder | null = null;
let raf = 0, tick: ReturnType<typeof setInterval> | undefined, ran = 0, since = 0, chunks: Blob[] = [], kept: Kept | null = null, asked = 0;
const elapsed = () => (ran + (since ? Date.now() - since : 0)) / 1000;
/** The live picture, for the sheet to show. */
export const picture = () => canvas;

const MIME = ["video/mp4;codecs=avc1,mp4a.40.2", "video/mp4;codecs=avc1,mp4a", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];

export function openRecorder(target: Target) {
  if (st.phase === "rec" || st.phase === "paused" || st.phase === "done") { set({ open: true }); return; } // one at a time: show the one that is on
  set({ target, open: true, phase: "starting", error: null, result: null, ended: null, secs: 0, bytes: 0 });
  void camera();
}
/** Turn the camera on (again after another camera or microphone is picked). Without a microphone it still records. */
async function camera() {
  const me = ++asked;
  stream?.getTracks().forEach((t) => t.stop()); stream = null;
  if (!navigator.mediaDevices?.getUserMedia) { set({ error: "This browser can't use the camera here. Open the app on https, or use Upload a video.", phase: "starting" }); return; }
  const v: MediaTrackConstraints = { ...(st.cam ? { deviceId: { exact: st.cam } } : { facingMode: st.facing }), width: { ideal: 1280 }, height: { ideal: 720 } };
  const a: MediaTrackConstraints | true = st.mic ? { deviceId: { exact: st.mic } } : true;
  let got: MediaStream | null = null, noMic = false;
  try { got = await navigator.mediaDevices.getUserMedia({ video: v, audio: a }); }
  catch { try { got = await navigator.mediaDevices.getUserMedia({ video: v }); noMic = true; } catch { /* no camera either */ } }
  if (me !== asked || !st.target) { got?.getTracks().forEach((t) => t.stop()); return; }
  if (!got) { set({ error: "The camera could not be opened. Allow the camera for this site, or close the app that is using it.", phase: "starting" }); return; }
  stream = got; got.getAudioTracks().forEach((t) => { t.enabled = !st.muted; });
  // the cable was pulled or another app took the camera
  got.getVideoTracks()[0]?.addEventListener("ended", () => { if (stream !== got) return; if (st.phase === "rec" || st.phase === "paused") stopRec("The camera stopped, so the recording ended here."); else if (st.phase === "ready") set({ error: "The camera stopped.", phase: "starting" }); });
  video ??= Object.assign(document.createElement("video"), { muted: true, playsInline: true });
  canvas ??= document.createElement("canvas");
  video.srcObject = got; await video.play().catch(() => undefined);
  const all = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[]);
  cancelAnimationFrame(raf); draw();
  set({ phase: "ready", error: null, noMic, cams: all.filter((d) => d.kind === "videoinput"), mics: all.filter((d) => d.kind === "audioinput" && d.deviceId) });
}
export const flip = () => { set({ cam: "", facing: st.facing === "environment" ? "user" : "environment" }); void camera(); };
export const pickCam = (cam: string) => { set({ cam }); void camera(); };
export const pickMic = (mic: string) => { set({ mic }); void camera(); };
export const mute = () => { const muted = !st.muted; stream?.getAudioTracks().forEach((t) => { t.enabled = !muted; }); set({ muted }); };
export const tryAgain = () => { set({ error: null }); void camera(); };

const clocks = new Map<string, Intl.DateTimeFormat>();
const clock = (tz: string | null) => { const k = tz ?? ""; let c = clocks.get(k); if (!c) clocks.set(k, c = new Intl.DateTimeFormat("en-IN", { timeZone: tz ?? undefined, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" })); return c; };
function draw() {
  const v = video, c = canvas, t = st.target;
  if (v && c && t && v.videoWidth) {
    // the size is fixed once it records: turning the phone would otherwise break the file
    if (st.phase !== "rec" && st.phase !== "paused" && (c.width !== v.videoWidth || c.height !== v.videoHeight)) { c.width = v.videoWidth; c.height = v.videoHeight; }
    const g = c.getContext("2d")!;
    const k = Math.min(c.width / v.videoWidth, c.height / v.videoHeight), w = v.videoWidth * k, h = v.videoHeight * k;
    if (w < c.width - 1 || h < c.height - 1) { g.fillStyle = "#000"; g.fillRect(0, 0, c.width, c.height); }
    g.drawImage(v, (c.width - w) / 2, (c.height - h) / 2, w, h);
    const tall = c.height > c.width, bar = Math.max(28, Math.round(Math.min(c.width, c.height) * 0.075)), rows = tall ? 2 : 1, pad = bar * 0.4;
    const left = `${t.ctx.shop} · ${t.ctx.subject} · ${t.stageLabel}`, right = `${t.ctx.staff} · ${clock(t.tz).format(new Date())}`;
    g.fillStyle = "rgba(30,58,138,.82)"; g.fillRect(0, c.height - bar * rows, c.width, bar * rows);
    g.fillStyle = "#fff"; g.textBaseline = "middle"; g.textAlign = "left"; g.font = `600 ${Math.round(bar * 0.42)}px system-ui, sans-serif`;
    g.fillText(left, pad, c.height - bar * (rows - 0.5), tall ? c.width - pad * 2 : c.width * 0.6);
    g.font = `${Math.round(bar * 0.38)}px system-ui, sans-serif`;
    if (tall) g.fillText(right, pad, c.height - bar / 2, c.width - pad * 2); else { g.textAlign = "right"; g.fillText(right, c.width - pad, c.height - bar / 2, c.width * 0.36); g.textAlign = "left"; }
  }
  raf = requestAnimationFrame(draw);
}

export function begin() {
  const t = st.target; if (!canvas || !stream || !t || st.phase !== "ready") return;
  const out = canvas.captureStream(30);
  stream.getAudioTracks().forEach((a) => out.addTrack(a));
  const mimeType = MIME.find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) ?? "";
  const r = new MediaRecorder(out, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond: bitrateFor(t.ctx.maxMinutes, t.ctx.maxMb) });
  const type = (r.mimeType || mimeType || "video/webm").split(";")[0]!;
  chunks = []; ran = 0; since = Date.now(); rec = r;
  const k: Kept = { key: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`, scope: t.ctx.scope, entity: t.entity, entityId: t.entityId, stage: t.stage, subject: t.ctx.subject, type, sec: null, show: t.ctx.showDefault, at: Date.now(), whole: false };
  kept = k; void box.save(k);
  r.ondataavailable = (e) => {
    if (!e.data.size) return;
    chunks.push(e.data); void box.piece(k.key, chunks.length, e.data);
    const bytes = st.bytes + e.data.size; set({ bytes });
    if (t.ctx.maxMb && bytes > t.ctx.maxMb * 1048576 * 0.96) stopRec(`Stopped at ${t.ctx.maxMb} MB, the largest file kept here.`);
  };
  r.onstop = () => {
    const sec = Math.max(1, Math.round(elapsed())); clearInterval(tick); since = 0;
    const blob = new Blob(chunks, { type }); chunks = []; rec = null; off();
    if (!blob.size) { void box.drop(k.key); kept = null; set({ phase: "starting", error: "Nothing was recorded. Try again.", open: true }); return; }
    kept = { ...k, sec, whole: true }; void box.save(kept);
    set({ phase: "done", result: { blob, url: URL.createObjectURL(blob), sec }, secs: sec, open: true });
  };
  r.onerror = () => stopRec("The recording stopped by itself.");
  r.start(1000);
  set({ phase: "rec", secs: 0, bytes: 0, ended: null });
  clearInterval(tick); tick = setInterval(() => { const s = Math.floor(elapsed()); if (s !== st.secs) set({ secs: s }); if (s >= t.ctx.maxMinutes * 60) stopRec(`Stopped at ${t.ctx.maxMinutes} minutes, the longest video allowed.`); }, 250);
}
/** Time spent paused isn't counted. */
export const pauseRec = () => { if (rec?.state === "recording") { rec.pause(); ran += Date.now() - since; since = 0; set({ phase: "paused" }); } };
export const resumeRec = () => { if (rec?.state === "paused") { rec.resume(); since = Date.now(); set({ phase: "rec" }); } };
export function stopRec(why: string | null = null) { if (rec && rec.state !== "inactive") { if (since) { ran += Date.now() - since; since = 0; } set({ ended: why }); rec.stop(); } }
/** Camera off (the light goes out). */
function off() { asked++; cancelAnimationFrame(raf); stream?.getTracks().forEach((t) => t.stop()); stream = null; if (video) video.srcObject = null; }
/** The sheet's ✕: hides it while recording, else leaves. */
export function closeRecorder() {
  if (st.phase === "rec" || st.phase === "paused" || st.phase === "done") { set({ open: false }); return; }
  off(); set({ target: null, open: false, phase: "off", error: null });
}
export const showRecorder = () => set({ open: true });
function forget() { if (st.result) URL.revokeObjectURL(st.result.url); if (kept) void box.drop(kept.key); kept = null; }
export function again() { const t = st.target; forget(); set({ result: null, phase: "off" }); if (t) openRecorder(t); }
export function discard() { forget(); off(); set({ target: null, open: false, phase: "off", result: null, ended: null }); }
/** Keep the recording: it is sent in the background. */
export function keep(show: boolean) {
  const r = st.result, k = kept; if (!r || !k) return;
  const next = { ...k, show }; kept = null; URL.revokeObjectURL(r.url);
  void box.save(next); set({ target: null, open: false, phase: "off", result: null, ended: null });
  add(next, r.blob);
}
/** A file picked from the phone. */
export function sendFile(t: Target, file: File) {
  const k: Kept = { key: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`, scope: t.ctx.scope, entity: t.entity, entityId: t.entityId, stage: t.stage, subject: t.ctx.subject, type: (file.type || "video/mp4").split(";")[0]!, sec: null, show: t.ctx.showDefault, at: Date.now(), whole: true };
  if (t.ctx.maxMb && file.size > t.ctx.maxMb * 1048576) return `The video is larger than ${t.ctx.maxMb} MB. Pick a shorter one.`;
  void box.save(k).then(() => box.piece(k.key, 1, file)); add(k, file); return null;
}

// ───────────────────────────── uploads, one after another ─────────────────────────────
const blobs = new Map<string, Blob>(); let sending = false;
const change = (key: string, p: Partial<Upload>) => set({ uploads: st.uploads.map((u) => (u.key === key ? { ...u, ...p } : u)) });
function add(k: Kept, blob: Blob) {
  if (st.uploads.some((u) => u.key === k.key)) return;
  blobs.set(k.key, blob);
  set({ uploads: [...st.uploads, { key: k.key, entity: k.entity, entityId: k.entityId, subject: k.subject, scope: k.scope, status: "waiting", pct: 0, error: null, size: blob.size, kept: k }] });
  void work();
}
export const retry = (key: string) => { change(key, { status: "waiting", error: null, pct: 0 }); void work(); };
export const dropUpload = (key: string) => { blobs.delete(key); void box.drop(key); set({ uploads: st.uploads.filter((u) => u.key !== key) }); };
async function work() {
  if (sending) return; sending = true;
  try {
    for (;;) {
      const u = st.uploads.find((x) => x.status === "waiting"); if (!u) break;
      change(u.key, { status: "sending", pct: 0 });
      const error = await send(u).catch(() => "No connection to the server");
      if (error) {
        change(u.key, { status: "failed", error });
        const id = st.uploads.find((x) => x.key === u.key)?.kept.videoId; // the record shows "Failed", not "Uploading" for a day
        if (id) void finishVideoUpload({ id, youtubeId: null, error: error.slice(0, 300) }).catch(() => undefined);
      }
      else { blobs.delete(u.key); await box.drop(u.key); set({ uploads: st.uploads.filter((x) => x.key !== u.key), saved: st.saved + 1 }); }
    }
  } finally { sending = false; }
}
async function send(u: Upload): Promise<string | null> {
  const blob = blobs.get(u.key); if (!blob) return "The recording is no longer on this device";
  const pct = (n: number) => change(u.key, { pct: n });
  let k = u.kept;
  const note = (p: Partial<Kept>) => { k = { ...k, ...p }; change(u.key, { kept: k }); return box.save(k); };
  const youtube = async (url: string, resume: boolean) => {
    const r = await toYoutube(url, blob, k.type, pct, resume);
    if (!r.id) return r;
    const f = await finishVideoUpload({ id: k.videoId!, youtubeId: r.id });
    return f.ok && f.data.status === "ready" ? r : { id: null, error: f.ok ? "The upload did not finish" : f.error.message };
  };
  // an upload that had begun carries on where it stopped
  if (k.videoId && k.uploadUrl) { const r = await youtube(k.uploadUrl, true); if (r.id) return null; if (!("gone" in r && r.gone)) return r.error; }
  const s = await startVideoUpload({ entity: k.entity, entityId: k.entityId, stage: k.stage, size: blob.size, contentType: k.type, durationSec: k.sec, showCustomer: k.show, retryOf: k.videoId ?? null });
  if (!s.ok) return s.error.message;
  if (s.data.already) return null;
  await note({ videoId: s.data.id, uploadUrl: s.data.uploadUrl });
  if (s.data.provider === "storage") return (await toStore(s.data.id, blob, k.type, pct)).error;
  return (await youtube(s.data.uploadUrl!, false)).error;
}

/** On opening the app: recordings this browser still holds for this user are offered (and whole ones sent). */
let restored = "";
export async function restore(scope: string) {
  if (restored === scope || typeof indexedDB === "undefined") return; restored = scope;
  for (const k of await box.list()) {
    if (k.scope !== scope || k.key === kept?.key || st.uploads.some((u) => u.key === k.key)) continue;
    if (!k.whole && Date.now() - k.at < 15_000) continue; // being recorded in another tab just now
    const blob = await box.blob(k); if (!blob) { void box.drop(k.key); continue; }
    blobs.set(k.key, blob);
    set({ uploads: [...st.uploads, { key: k.key, entity: k.entity, entityId: k.entityId, subject: k.subject, scope, status: "failed", pct: 0, error: k.whole ? "Not sent yet" : "Cut short: the page was closed while recording", size: blob.size, kept: { ...k, whole: true } }] });
  }
}
