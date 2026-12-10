"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button, Checkbox, Select } from "@/components/ui";
import { begin, again, closeRecorder, discard, dropUpload, flip, keep, mute, pauseRec, pickCam, pickMic, picture, restore, resumeRec, retry, showRecorder, stopRec, tryAgain, useRecorder, type Upload } from "./recorder-store";

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s) % 60).padStart(2, "0")}`;
const mb = (n: number) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;
const PATH = { repair_job: "/repairs", used_device: "/used-devices", rental: "/rentals" } as const;

/** One recording on its way: how far it is, and what to do when it didn't arrive. */
export function UploadRow({ u, link = false }: { u: Upload; link?: boolean }) {
  return (
    <div className="rounded-md bg-brand-soft px-3 py-2 text-[13px] text-accent-2">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1">
          {link && <Link href={`${PATH[u.entity]}/${u.entityId}`} className="block truncate font-semibold hover:underline">{u.subject}</Link>}
          {u.status === "sending" ? (u.pct >= 99 ? "Almost done…" : `Saving the video… ${u.pct}%`) : u.status === "waiting" ? "Waiting to be saved" : <span className="text-stop">Video not saved ({mb(u.size)}): {u.error}</span>}
        </span>
        {u.status === "failed" && <>
          <button type="button" className="h-8 shrink-0 rounded-md bg-accent px-3 font-semibold text-white" onClick={() => retry(u.key)}>Save now</button>
          <button type="button" className="h-8 shrink-0 rounded-md px-2 text-stop" onClick={() => { if (confirm("Throw this recording away? It has not been saved anywhere else.")) dropUpload(u.key); }}>Throw away</button>
        </>}
      </div>
      {u.status === "sending" && <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white"><div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${u.pct}%` }} /></div>}
    </div>
  );
}

/** The live picture: the store's own canvas, moved in here. */
function Picture() {
  const at = useRef<HTMLDivElement>(null);
  const { phase } = useRecorder();
  useEffect(() => { const c = picture(), d = at.current; if (c && d) { c.className = "max-h-full max-w-full object-contain"; d.replaceChildren(c); } }, [phase]);
  return <div ref={at} className="flex h-full w-full items-center justify-center" />;
}

/**
 * Video evidence in the app shell (docs/30 §4): the camera (full screen on phones), a small pill while staff work in
 * another screen ("REC 0:34", "Paused", "Saving 40%"), and a warning before the page is closed with a video unsaved.
 */
export function VideoDock({ scope }: { scope: string }) {
  const r = useRecorder();
  const [list, setList] = useState(false);
  const [show, setShow] = useState<boolean | null>(null);
  useEffect(() => { void restore(scope); }, [scope]);
  const live = r.phase === "rec" || r.phase === "paused";
  const ups = r.uploads.filter((u) => u.scope === scope);
  const busy = live || r.phase === "done" || ups.some((u) => u.status !== "failed");
  useEffect(() => {
    if (!busy) return;
    const f = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", f); return () => window.removeEventListener("beforeunload", f);
  }, [busy]);
  useEffect(() => {
    if (!r.open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); closeRecorder(); } };
    window.addEventListener("keydown", k, true); return () => window.removeEventListener("keydown", k, true);
  }, [r.open]);

  const t = r.target, failed = ups.filter((u) => u.status === "failed").length, sending = ups.find((u) => u.status === "sending");
  if (!r.open || !t) {
    if (!live && r.phase !== "done" && !ups.length) return null;
    return (
      <div className="fixed bottom-3 right-3 z-[146] flex max-w-[calc(100vw-24px)] flex-col items-end gap-2 max-sm:bottom-[78px]">
        {list && ups.length > 0 && <div className="flex w-[360px] max-w-full flex-col gap-1.5 rounded-xl border border-line bg-white p-2 shadow-[0_16px_48px_rgba(16,24,40,.3)]">{ups.map((u) => <UploadRow key={u.key} u={u} link />)}</div>}
        {ups.length > 0 && <button type="button" onClick={() => setList(!list)} aria-expanded={list} className={`h-10 rounded-full px-4 text-[13.5px] font-semibold shadow-lg ${failed && !sending ? "border border-stop bg-white text-stop" : "bg-accent text-white"}`}>{sending ? `Saving video ${sending.pct}%` : failed ? `${failed} video${failed === 1 ? "" : "s"} not saved` : "Video waiting"}</button>}
        {(live || r.phase === "done") && <div className="flex h-11 items-center gap-1 rounded-full bg-brand pl-4 pr-1 text-[13.5px] font-semibold text-white shadow-lg">
          <button type="button" onClick={showRecorder} className="flex min-w-0 items-center gap-2" aria-label="Show the recording">
            {live && <span className={`h-2.5 w-2.5 rounded-full bg-[#ff5a5a] ${r.phase === "rec" ? "animate-pulse" : "opacity-50"}`} />}
            <span className="tabular-nums">{r.phase === "done" ? "Video to save" : `${r.phase === "paused" ? "Paused" : "REC"} ${mmss(r.secs)}`}</span>
            <span className="max-w-[120px] truncate font-normal opacity-80">{t?.ctx.subject.split(" · ")[0]}</span>
          </button>
          {live && <button type="button" aria-label={r.phase === "rec" ? "Pause" : "Go on recording"} onClick={r.phase === "rec" ? pauseRec : resumeRec} className="grid h-9 w-9 place-items-center rounded-full hover:bg-white/15">{r.phase === "rec" ? "❚❚" : "●"}</button>}
          {live ? <button type="button" aria-label="Stop" onClick={() => stopRec()} className="grid h-9 w-9 place-items-center rounded-full bg-white/15">■</button>
            : <button type="button" onClick={showRecorder} className="h-9 rounded-full bg-white px-3 text-accent-2">Open</button>}
        </div>}
      </div>
    );
  }

  const left = t.ctx.maxMinutes * 60 - r.secs, see = show ?? t.ctx.showDefault;
  const round = "grid h-12 min-w-12 place-items-center rounded-full bg-white/15 px-3 text-[13px] font-semibold text-white disabled:opacity-40";
  return (
    <div className="fixed inset-0 z-[165] flex items-center justify-center bg-title/60 p-4 max-sm:p-0" role="dialog" aria-modal="true" aria-label="Record video">
      <div className="flex max-h-[94vh] w-[820px] max-w-full flex-col overflow-hidden rounded-xl bg-[#0b1220] text-white max-sm:h-[100dvh] max-sm:max-h-none max-sm:rounded-none">
        <header className="flex shrink-0 items-center gap-3 px-4 py-2.5 max-sm:pt-[max(10px,env(safe-area-inset-top))]">
          <div className="min-w-0 flex-1"><div className="truncate text-[15px] font-semibold">{t.stageLabel}</div><div className="truncate text-[12.5px] opacity-70">{t.ctx.subject}</div></div>
          {live && <span className="flex items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-[14px] font-semibold tabular-nums"><span className={`h-2.5 w-2.5 rounded-full bg-[#ff5a5a] ${r.phase === "rec" ? "animate-pulse" : "opacity-50"}`} />{r.phase === "paused" ? "Paused " : ""}{mmss(r.secs)} / {t.ctx.maxMinutes}:00</span>}
          <button type="button" onClick={closeRecorder} aria-label={live || r.phase === "done" ? "Hide, keep recording" : "Close"} title={live ? "Hide: the recording goes on" : undefined} className="grid h-10 min-w-10 place-items-center rounded-lg px-2 text-[14px] hover:bg-white/10">{live ? "Hide" : "✕"}</button>
        </header>
        <div className="relative min-h-0 flex-1 bg-black sm:h-[460px] sm:flex-none">
          {r.phase === "done" && r.result ? <video src={r.result.url} controls playsInline className="h-full w-full object-contain" /> : <Picture />}
          {r.phase === "starting" && <div className="absolute inset-0 grid place-items-center bg-black/70 p-6 text-center text-[14.5px]">{r.error ? <div className="flex max-w-[380px] flex-col items-center gap-3"><span>{r.error}</span><Button type="button" onClick={tryAgain}>Try again</Button></div> : "Opening the camera…"}</div>}
          {(r.noMic || r.muted) && r.phase !== "done" && r.phase !== "starting" && <div className="absolute left-3 top-3 rounded-full bg-black/60 px-3 py-1 text-[12.5px]">{r.muted && !r.noMic ? "Sound is off" : "No microphone: the video has no sound"}</div>}
          {live && left <= 30 && <div className="absolute right-3 top-3 rounded-full bg-[#c62828] px-3 py-1 text-[12.5px] font-semibold">{Math.max(0, left)} s left</div>}
          {r.ended && r.phase === "done" && <div className="absolute inset-x-3 top-3 rounded-lg bg-black/70 px-3 py-1.5 text-center text-[13px]">{r.ended}</div>}
        </div>
        <footer className="flex shrink-0 flex-col gap-2.5 px-4 py-3 max-sm:pb-[max(14px,env(safe-area-inset-bottom))]">
          {r.phase === "ready" && <>
            {(r.cams.length > 1 || r.mics.length > 1) && <div className="flex gap-2 max-sm:hidden">
              {r.cams.length > 1 && <Select value={r.cam} onChange={(e) => pickCam(e.target.value)} aria-label="Camera"><option value="">Back camera</option>{r.cams.map((c, i) => <option key={c.deviceId || i} value={c.deviceId}>{c.label || `Camera ${i + 1}`}</option>)}</Select>}
              {r.mics.length > 1 && <Select value={r.mic} onChange={(e) => pickMic(e.target.value)} aria-label="Microphone"><option value="">Usual microphone</option>{r.mics.map((c, i) => <option key={c.deviceId || i} value={c.deviceId}>{c.label || `Microphone ${i + 1}`}</option>)}</Select>}
            </div>}
            <p className="text-center text-[12.5px] opacity-70">Up to {t.ctx.maxMinutes} minutes{t.ctx.maxMb ? ` or ${t.ctx.maxMb} MB` : ""}. The shop, the record, your name and the time are printed on the video.</p>
          </>}
          {r.phase !== "done" ? (
            <div className="flex items-center justify-between">
              <button type="button" className={round} onClick={mute} disabled={r.noMic || r.phase === "starting"}>{r.muted || r.noMic ? "Sound off" : "Sound on"}</button>
              {live
                ? <button type="button" aria-label="Stop" onClick={() => stopRec()} className="grid h-[68px] w-[68px] place-items-center rounded-full border-4 border-white"><span className="h-6 w-6 rounded-[5px] bg-[#e53935]" /></button>
                : <button type="button" aria-label="Start recording" onClick={begin} disabled={r.phase !== "ready"} className="grid h-[68px] w-[68px] place-items-center rounded-full border-4 border-white disabled:opacity-40"><span className="h-12 w-12 rounded-full bg-[#e53935]" /></button>}
              {live ? <button type="button" className={round} onClick={r.phase === "rec" ? pauseRec : resumeRec}>{r.phase === "rec" ? "Pause" : "Go on"}</button>
                : <button type="button" className={round} onClick={flip} disabled={r.phase !== "ready" || r.cams.length < 2}>Flip</button>}
            </div>
          ) : r.result && (
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
              <div className="flex flex-1 items-center gap-3 text-[13px] [&_label]:!text-white"><Checkbox label="Customer sees it" checked={see} onChange={(e) => setShow(e.target.checked)} /><span className="opacity-70">{mmss(r.result.sec)} · {mb(r.result.blob.size)}</span></div>
              <div className="grid grid-cols-3 gap-2 sm:flex">
                <Button type="button" variant="secondary" className="max-sm:!h-11 !border-white/20 !bg-transparent !text-white" onClick={() => { if (confirm("Throw this recording away?")) { setShow(null); discard(); } }}>Throw away</Button>
                <Button type="button" variant="secondary" className="max-sm:!h-11" onClick={() => { if (confirm("Record again? This recording is thrown away.")) again(); }}>Again</Button>
                <Button type="button" className="max-sm:!h-11" onClick={() => { keep(see); setShow(null); }}>Save</Button>
              </div>
            </div>
          )}
        </footer>
      </div>
    </div>
  );
}
