"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, Checkbox, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useTimeZone } from "@/components/phone/CountryContext";
import { fmtDateTime } from "@/lib/format";
import type { VideoEntity } from "@/lib/db/schema/video";
import type { VideoView } from "@/lib/services/video";
import { STAGES, youtubeEmbed, youtubeWatch } from "@/lib/services/video-config";
import { finishVideoUpload, removeVideo, setVideoShow, startVideoUpload } from "@/app/(app)/videos/actions";

type Ctx = { shop: string; subject: string; staff: string; maxMinutes: number; showDefault: boolean; provider: "youtube" | "storage"; channelTitle: string | null };

/**
 * Video evidence on a record (docs/30 §4): the list (YouTube embed or the stored file), "Record video" with the
 * info bar burnt in, "Upload a video" from the phone, show to customer, delete.
 */
export function VideoEvidence({ entity, entityId, initial, ctx, perms, defaultStage }: {
  entity: VideoEntity; entityId: number; initial: VideoView[]; ctx: Ctx; defaultStage?: string;
  perms: { record: boolean; share: boolean; del: boolean };
}) {
  const router = useRouter();
  const tz = useTimeZone();
  const [recording, setRecording] = useState(false);
  const [playing, setPlaying] = useState<number | null>(null);
  const [pending, start] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  const [stage, setStage] = useState(defaultStage ?? STAGES[entity][0]!.key);
  const [busy, setBusy] = useState<string | null>(null);

  const upload = async (blob: Blob, durationSec: number | null, showCustomer: boolean, st: string) => {
    setBusy("Starting upload…");
    try {
      const contentType = blob.type || "video/webm";
      const r = await startVideoUpload({ entity, entityId, stage: st, size: blob.size, contentType, durationSec, showCustomer });
      if (!r.ok) { toast(r.error.message, "error"); return false; }
      if (r.data.provider === "storage") {
        setBusy("Saving the video…");
        const res = await fetch(`/api/video/upload?id=${r.data.id}`, { method: "POST", headers: { "content-type": contentType }, body: blob });
        const j = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string };
        if (!j.ok) { toast(j.message ?? "The video could not be saved", "error"); return false; }
      } else {
        const ytId = await putToYoutube(r.data.uploadUrl!, blob, contentType, (p) => setBusy(`Uploading to YouTube… ${p}%`));
        const f = await finishVideoUpload({ id: r.data.id, youtubeId: ytId.id, error: ytId.error });
        if (!f.ok || f.data.status !== "ready") { toast(f.ok ? ytId.error ?? "The upload did not finish" : f.error.message, "error"); return false; }
      }
      toast("Video saved"); router.refresh(); return true;
    } finally { setBusy(null); }
  };

  return (
    <Card className="flex flex-col gap-2 text-[13.5px]">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-[15px] font-semibold">Video evidence</h2>
        {perms.record && <>
          <Select value={stage} onChange={(e) => setStage(e.target.value)} className="!h-[32px] !w-auto" aria-label="Stage">{STAGES[entity].map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</Select>
          <Button type="button" onClick={() => setRecording(true)} disabled={!!busy}>● Record video</Button>
          <Button type="button" variant="secondary" disabled={!!busy} onClick={() => fileRef.current?.click()}>Upload a video</Button>
          <input ref={fileRef} type="file" accept="video/*" capture="environment" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f, null, ctx.showDefault, stage); }} />
        </>}
      </div>
      {busy && <div className="rounded-md bg-brand-soft px-3 py-2 text-accent-2">{busy}</div>}
      {!initial.length && <p className="text-ink-soft">No videos yet. {ctx.provider === "youtube" ? `Videos go to YouTube (unlisted${ctx.channelTitle ? `, ${ctx.channelTitle}` : ""}).` : "Videos are kept here (YouTube isn't connected)."}</p>}
      <ul className="flex flex-col gap-1.5">
        {initial.map((v) => (
          <li key={v.id} className="rounded-md border border-line-soft p-2">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="font-semibold text-accent-2 hover:underline" onClick={() => setPlaying(playing === v.id ? null : v.id)} disabled={v.status !== "ready"}>{v.stageLabel}</button>
              <span className="text-[12px] text-ink-soft">{fmtDateTime(v.recordedAt, tz)}{v.by ? ` · ${v.by}` : ""}{v.durationSec ? ` · ${Math.floor(v.durationSec / 60)}:${String(v.durationSec % 60).padStart(2, "0")}` : ""}</span>
              {v.status === "uploading" && <Badge tone="amber">Uploading</Badge>}
              {v.status === "failed" && <Badge tone="red" >Failed{v.error ? ` — ${v.error}` : ""}</Badge>}
              <span className="flex-1" />
              {v.status === "ready" && perms.share && <Checkbox label="Customer sees it" checked={v.showCustomer} disabled={pending} onChange={(e) => start(async () => { const r = await setVideoShow({ id: v.id, show: e.target.checked }); if (r.ok) router.refresh(); else toast(r.error.message, "error"); })} />}
              {v.youtubeId && <a className="text-[12.5px] text-accent hover:underline" href={youtubeWatch(v.youtubeId)} target="_blank" rel="noreferrer">YouTube</a>}
              {perms.del && <button type="button" className="text-[12.5px] text-stop hover:underline" disabled={pending} onClick={() => { if (confirm("Delete this video? It is removed from YouTube / the file store too.")) start(async () => { const r = await removeVideo({ id: v.id }); if (r.ok) router.refresh(); else toast(r.error.message, "error"); }); }}>Delete</button>}
            </div>
            {playing === v.id && (v.youtubeId
              ? <iframe className="mt-2 aspect-video w-full rounded" src={youtubeEmbed(v.youtubeId)} title={v.title} allow="encrypted-media; picture-in-picture" allowFullScreen />
              : v.url ? <video className="mt-2 w-full rounded" src={v.url} controls playsInline /> : null)}
          </li>
        ))}
      </ul>
      {recording && <Recorder ctx={ctx} stageLabel={STAGES[entity].find((x) => x.key === stage)?.label ?? stage} tz={tz} onClose={() => setRecording(false)}
        onDone={async (blob, sec, show) => { const ok = await upload(blob, sec, show, stage); if (ok) setRecording(false); return ok; }} />}
    </Card>
  );
}

/** PUT the file to YouTube's resumable session; YouTube answers with the video resource. */
function putToYoutube(url: string, blob: Blob, contentType: string, progress: (p: number) => void): Promise<{ id: string | null; error: string | null }> {
  return new Promise((resolve) => {
    const x = new XMLHttpRequest();
    x.open("PUT", url);
    x.setRequestHeader("content-type", contentType);
    x.upload.onprogress = (e) => { if (e.lengthComputable) progress(Math.round((100 * e.loaded) / e.total)); };
    x.onload = () => {
      try { const j = JSON.parse(x.responseText) as { id?: string; error?: { message?: string } }; resolve(j.id ? { id: j.id, error: null } : { id: null, error: j.error?.message ?? `YouTube answered ${x.status}` }); }
      catch { resolve({ id: null, error: `YouTube answered ${x.status}` }); }
    };
    x.onerror = () => resolve({ id: null, error: "The upload was blocked or the connection dropped" });
    x.send(blob);
  });
}

const MIME = ["video/mp4;codecs=avc1,mp4a", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];

/**
 * The recorder: camera + mic into a canvas with the info bar (shop · record · stage · staff · running clock in the
 * shop's time zone), recorded from the canvas so the bar is part of the video (no ffmpeg on the server).
 */
function Recorder({ ctx, stageLabel, tz, onClose, onDone }: { ctx: Ctx; stageLabel: string; tz: string | null; onClose: () => void; onDone: (b: Blob, sec: number, show: boolean) => Promise<boolean> }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const startedAt = useRef(0);
  const [cams, setCams] = useState<MediaDeviceInfo[]>([]);
  const [cam, setCam] = useState("");
  const [state, setState] = useState<"idle" | "rec" | "done">("idle");
  const [secs, setSecs] = useState(0);
  const [result, setResult] = useState<{ blob: Blob; url: string; sec: number } | null>(null);
  const [show, setShow] = useState(ctx.showDefault);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // camera on (and again when another camera is picked)
  useEffect(() => {
    let stop = false;
    (async () => {
      try {
        streamRef.current?.getTracks().forEach((t) => t.stop());
        const st = await navigator.mediaDevices.getUserMedia({ video: cam ? { deviceId: { exact: cam }, width: { ideal: 1280 }, height: { ideal: 720 } } : { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: true });
        if (stop) { st.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = st;
        if (videoRef.current) { videoRef.current.srcObject = st; await videoRef.current.play().catch(() => undefined); }
        const all = await navigator.mediaDevices.enumerateDevices();
        setCams(all.filter((d) => d.kind === "videoinput"));
      } catch { setErr("The camera could not be opened — allow camera and microphone for this site"); }
    })();
    return () => { stop = true; };
  }, [cam]);
  useEffect(() => () => { streamRef.current?.getTracks().forEach((t) => t.stop()); }, []);

  // draw: camera frame + info bar
  useEffect(() => {
    let raf = 0;
    const clock = new Intl.DateTimeFormat("en-IN", { timeZone: tz ?? undefined, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const draw = () => {
      const v = videoRef.current, c = canvasRef.current;
      if (v && c && v.videoWidth) {
        if (c.width !== v.videoWidth) { c.width = v.videoWidth; c.height = v.videoHeight; }
        const g = c.getContext("2d")!;
        g.drawImage(v, 0, 0, c.width, c.height);
        const h = Math.max(28, Math.round(c.height * 0.075));
        g.fillStyle = "rgba(30,58,138,.82)"; g.fillRect(0, c.height - h, c.width, h);
        g.fillStyle = "#fff"; g.font = `600 ${Math.round(h * 0.42)}px system-ui, sans-serif`; g.textBaseline = "middle";
        g.fillText(`${ctx.shop} · ${ctx.subject} · ${stageLabel}`, h * 0.4, c.height - h / 2, c.width * 0.62);
        g.textAlign = "right"; g.font = `${Math.round(h * 0.38)}px system-ui, sans-serif`;
        g.fillText(`${ctx.staff} · ${clock.format(new Date())}`, c.width - h * 0.4, c.height - h / 2, c.width * 0.36);
        g.textAlign = "left";
        if (recRef.current?.state === "recording") { g.fillStyle = "#C62828"; g.beginPath(); g.arc(h * 0.7, h * 0.7, h * 0.22, 0, Math.PI * 2); g.fill(); }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [ctx, stageLabel, tz]);

  // running time, stop at the limit
  useEffect(() => {
    if (state !== "rec") return;
    const t = setInterval(() => {
      const s = Math.floor((Date.now() - startedAt.current) / 1000);
      setSecs(s);
      if (s >= ctx.maxMinutes * 60) recRef.current?.stop();
    }, 500);
    return () => clearInterval(t);
  }, [state, ctx.maxMinutes]);

  const begin = () => {
    const c = canvasRef.current, st = streamRef.current;
    if (!c || !st) return;
    const out = c.captureStream(30);
    st.getAudioTracks().forEach((a) => out.addTrack(a));
    const mimeType = MIME.find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) ?? "";
    const rec = new MediaRecorder(out, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond: 2_000_000 });
    chunks.current = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
    rec.onstop = () => {
      const blob = new Blob(chunks.current, { type: (rec.mimeType || "video/webm").split(";")[0] });
      const sec = Math.round((Date.now() - startedAt.current) / 1000);
      setResult({ blob, url: URL.createObjectURL(blob), sec }); setState("done");
    };
    recRef.current = rec; startedAt.current = Date.now(); setSecs(0);
    rec.start(1000); setState("rec");
  };
  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

  return (
    <Modal title={`Record — ${stageLabel}`} onClose={() => { if (state !== "rec") onClose(); }} width="w-[760px]">
      <div className="flex flex-col gap-2">
        {err && <p className="font-semibold text-stop">{err}</p>}
        <video ref={videoRef} muted playsInline className="hidden" />
        {state !== "done" ? <canvas ref={canvasRef} className="aspect-video w-full rounded bg-black" /> : result && <video src={result.url} controls playsInline className="w-full rounded" />}
        <div className="flex flex-wrap items-center gap-2">
          {cams.length > 1 && state === "idle" && <Select value={cam} onChange={(e) => setCam(e.target.value)} className="!w-auto" aria-label="Camera"><option value="">Back camera</option>{cams.map((c, i) => <option key={c.deviceId} value={c.deviceId}>{c.label || `Camera ${i + 1}`}</option>)}</Select>}
          <span className="text-[13px] text-ink-soft">{state === "rec" ? `● ${mmss(secs)} of ${ctx.maxMinutes}:00` : `Up to ${ctx.maxMinutes} minutes`}</span>
          <span className="flex-1" />
          {state === "idle" && <Button type="button" onClick={begin} disabled={!!err}>● Start</Button>}
          {state === "rec" && <>
            <Button type="button" variant="secondary" onClick={() => { const r = recRef.current; if (r?.state === "recording") r.pause(); else r?.resume(); }}>Pause / resume</Button>
            <Button type="button" onClick={() => recRef.current?.stop()}>■ Stop</Button>
          </>}
          {state === "done" && result && <>
            <Checkbox label="Customer sees it" checked={show} onChange={(e) => setShow(e.target.checked)} />
            <Button type="button" variant="ghost" disabled={saving} onClick={() => { URL.revokeObjectURL(result.url); setResult(null); setState("idle"); }}>Record again</Button>
            <Button type="button" disabled={saving} onClick={async () => { setSaving(true); const ok = await onDone(result.blob, result.sec, show); setSaving(false); if (ok) { streamRef.current?.getTracks().forEach((t) => t.stop()); } }}>{saving ? "Saving…" : `Save video (${(result.blob.size / 1048576).toFixed(1)} MB)`}</Button>
          </>}
        </div>
      </div>
    </Modal>
  );
}
