"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, Checkbox, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useTimeZone } from "@/components/phone/CountryContext";
import { fmtDateTime } from "@/lib/format";
import type { VideoEntity } from "@/lib/db/schema/video";
import type { VideoView } from "@/lib/services/video";
import { STAGES, youtubeEmbed, youtubeWatch } from "@/lib/services/video-config";
import { nameVideo, removeVideo, setVideoShow } from "@/app/(app)/videos/actions";
import { openRecorder, sendFile, useRecorder, type Target } from "./recorder-store";
import { UploadRow } from "./VideoDock";
import type { VideoCtx } from "./video-box";

/**
 * Video evidence on a record (docs/30 §4): the list (YouTube embed or the stored file), "Record video" with the
 * info bar burnt in, "Upload a video" from the phone, show to customer, name, delete. Recording and sending live in
 * `recorder-store` / `VideoDock`, so staff can go on working in another screen meanwhile.
 */
export function VideoEvidence({ entity, entityId, initial, ctx, perms, defaultStage }: {
  entity: VideoEntity; entityId: number; initial: VideoView[]; ctx: VideoCtx; defaultStage?: string;
  perms: { record: boolean; share: boolean; del: boolean };
}) {
  const router = useRouter();
  const tz = useTimeZone();
  const r = useRecorder();
  const [playing, setPlaying] = useState<number | null>(null);
  const [pending, start] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  const [stage, setStage] = useState(defaultStage ?? STAGES[entity][0]!.key);
  const seen = useRef(r.saved);
  useEffect(() => { if (seen.current !== r.saved) { seen.current = r.saved; router.refresh(); } }, [r.saved, router]);

  const target = (): Target => ({ entity, entityId, stage, stageLabel: STAGES[entity].find((x) => x.key === stage)?.label ?? stage, ctx, tz });
  const here = r.target?.entity === entity && r.target.entityId === entityId && r.phase !== "off";
  const sending = r.uploads.filter((u) => u.entity === entity && u.entityId === entityId && u.scope === ctx.scope);
  // a try still in this browser's box is drawn once, with its progress
  const list = initial.filter((v) => !sending.some((u) => u.kept.videoId === v.id));
  const rename = (v: VideoView) => {
    const name = prompt("Name for this video", v.name); if (name === null) return;
    start(async () => { const x = await nameVideo({ id: v.id, name }); if (x.ok) router.refresh(); else toast(x.error.message, "error"); });
  };

  return (
    <Card className="flex flex-col gap-2 text-[13.5px]">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-[15px] font-semibold max-sm:w-full max-sm:flex-none">Video evidence</h2>
        {perms.record && <div className="flex items-center gap-2 max-sm:grid max-sm:w-full max-sm:grid-cols-2">
          <Select value={stage} onChange={(e) => setStage(e.target.value)} className="!h-[32px] !w-auto max-sm:col-span-2 max-sm:!h-11 max-sm:!w-full" aria-label="Stage">{STAGES[entity].map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</Select>
          <Button type="button" className="max-sm:!h-11" onClick={() => openRecorder(target())} disabled={ctx.left === 0 && !here}>{here ? "● Recording…" : "● Record video"}</Button>
          <Button type="button" className="max-sm:!h-11" variant="secondary" disabled={ctx.left === 0} onClick={() => fileRef.current?.click()}>Upload a video</Button>
          <input ref={fileRef} type="file" accept="video/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) { const no = sendFile(target(), f); if (no) toast(no, "error"); } }} />
        </div>}
      </div>
      {perms.record && <p className="text-[12.5px] text-ink-soft">
        {ctx.left === 0 ? "Today's limit of videos is reached. You can record again tomorrow." : <>Up to {ctx.maxMinutes} minute{ctx.maxMinutes === 1 ? "" : "s"}{ctx.maxMb ? ` or ${ctx.maxMb} MB` : ""} each{ctx.left <= 20 ? `, ${ctx.left} more today` : ""}.</>}{" "}
        {ctx.provider === "youtube" ? `Kept on YouTube (unlisted${ctx.channelTitle ? `, ${ctx.channelTitle}` : ""}).` : "Kept in the app."}
      </p>}
      {sending.map((u) => <UploadRow key={u.key} u={u} />)}
      {!list.length && !sending.length && <p className="text-ink-soft">No videos yet.</p>}
      <ul className="flex flex-col gap-1.5">
        {list.map((v) => (
          <li key={v.id} className="rounded-md border border-line-soft p-2">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="font-semibold text-accent-2 hover:underline" onClick={() => setPlaying(playing === v.id ? null : v.id)} disabled={v.status !== "ready"}>▶ {v.stageLabel}{v.name && `: ${v.name}`}</button>
              <span className="text-[12px] text-ink-soft">{fmtDateTime(v.recordedAt, tz)}{v.by ? ` · ${v.by}` : ""}{v.durationSec ? ` · ${Math.floor(v.durationSec / 60)}:${String(v.durationSec % 60).padStart(2, "0")}` : ""}</span>
              {v.status === "uploading" && <Badge tone="amber">Uploading</Badge>}
              {v.status === "failed" && <Badge tone="red" >Failed{v.error ? ` — ${v.error}` : ""}</Badge>}
              <span className="flex-1" />
              {v.status === "ready" && perms.share && <Checkbox label="Customer sees it" checked={v.showCustomer} disabled={pending} onChange={(e) => start(async () => { const r = await setVideoShow({ id: v.id, show: e.target.checked }); if (r.ok) router.refresh(); else toast(r.error.message, "error"); })} />}
              {v.youtubeId && <a className="text-[12.5px] text-accent hover:underline" href={youtubeWatch(v.youtubeId)} target="_blank" rel="noreferrer">YouTube</a>}
              {perms.record && <button type="button" className="text-[12.5px] text-accent-2 hover:underline" disabled={pending} onClick={() => rename(v)}>Rename</button>}
              {perms.del && <button type="button" className="text-[12.5px] text-stop hover:underline" disabled={pending} onClick={() => { if (confirm("Delete this video? It is removed from YouTube / the file store too.")) start(async () => { const r = await removeVideo({ id: v.id }); if (r.ok) router.refresh(); else toast(r.error.message, "error"); }); }}>Delete</button>}
            </div>
            {playing === v.id && (v.youtubeId
              ? <iframe className="mt-2 aspect-video w-full rounded" src={youtubeEmbed(v.youtubeId)} title={v.title} allow="encrypted-media; picture-in-picture" allowFullScreen />
              : v.url ? <video className="mt-2 w-full rounded" src={v.url} controls playsInline /> : null)}
          </li>
        ))}
      </ul>
    </Card>
  );
}
