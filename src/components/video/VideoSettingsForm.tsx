"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Checkbox, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { CHANNEL_LABEL, ENTITY_LABEL, VIDEO_CHANNELS, type VideoChannel, type VideoSettings } from "@/lib/services/video-config";
import { VIDEO_ENTITIES } from "@/lib/db/schema/video";
import { disconnectChannel, saveVideoSettings } from "@/app/(app)/videos/actions";

type Pub = Omit<VideoSettings, "own"> & { own: { clientId: string; clientSecret: string | null; refreshToken: string | null; channelId: string; channelTitle: string } };

/** Settings › Video evidence (mock-up D in docs/30): channel, records, limits, the shop's own Google client. */
export function VideoSettingsForm({ initial, platform, message }: { initial: Pub; platform: { ready: boolean; clientReady: boolean; maxMinutes: number; perDay: number }; message: string | null }) {
  const router = useRouter();
  const [v, setV] = useState(initial);
  const [secret, setSecret] = useState("");
  const [err, setErr] = useState<Record<string, string[]>>({});
  const [pending, start] = useTransition();
  const save = (after?: () => void) => start(async () => {
    const r = await saveVideoSettings({ channel: v.channel, entities: v.entities, maxMinutes: v.maxMinutes, showCustomerDefault: v.showCustomerDefault, storageMaxMb: v.storageMaxMb, clientId: v.own.clientId, clientSecret: secret || null });
    if (r.ok) { setErr({}); setSecret(""); toast("Saved"); router.refresh(); after?.(); } else { setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); }
  });
  const connected = !!initial.own.refreshToken;
  return (
    <div className="flex flex-col gap-3 pb-16">
      {message && <Alert tone="info">{message}</Alert>}
      <div className="gbox flex flex-col gap-2 p-3">
        <h3 className="font-semibold">Where videos go</h3>
        {VIDEO_CHANNELS.map((c) => (
          <label key={c} className="flex items-start gap-2 text-[14px]">
            <input type="radio" name="channel" checked={v.channel === c} onChange={() => setV({ ...v, channel: c as VideoChannel })} className="mt-1" />
            <span><b>{CHANNEL_LABEL[c]}</b><br /><span className="text-[12.5px] text-ink-soft">
              {c === "platform" && (platform.ready ? `Ready. Up to ${platform.maxMinutes} min a video, ${platform.perDay} videos a day.` : "Not set up by us yet — videos are kept here until it is.")}
              {c === "own" && (connected ? `Connected: ${initial.own.channelTitle || initial.own.channelId}` : "Connect your Google account below. Your videos, your channel, your YouTube limits.")}
              {c === "storage" && `Up to ${v.storageMaxMb} MB a video, kept in your file store.`}
            </span></span>
          </label>
        ))}
      </div>
      {v.channel === "own" && (
        <div className="gbox flex flex-col gap-2 p-3">
          <h3 className="font-semibold">Your YouTube channel</h3>
          {connected
            ? <div className="flex flex-wrap items-center gap-2"><span>Connected to <b>{initial.own.channelTitle || initial.own.channelId}</b></span>
                <Button type="button" variant="secondary" disabled={pending} onClick={() => start(async () => { const r = await disconnectChannel({}); if (r.ok) { if (r.data.google === "failed") toast("Disconnected here, but Google did not confirm. Remove the app in your Google account too.", "error"); else toast("Disconnected"); router.refresh(); } else toast(r.error.message, "error"); })}>Disconnect</Button>
                <a className="text-[13px] text-accent hover:underline" href="/api/video/google/start?for=own">Connect another</a></div>
            : <div><Button type="button" disabled={pending || (!platform.clientReady && !v.own.clientId)} onClick={() => save(() => { window.location.href = "/api/video/google/start?for=own"; })}>Connect with Google</Button>
                {!platform.clientReady && !v.own.clientId && <p className="mt-1 text-[12.5px] text-ink-soft">Enter your own Google client below first.</p>}</div>}
          <p className="text-[12.5px] text-ink-soft">Uses YouTube API Services to upload the videos you record as unlisted, check that they arrived, and delete the ones you delete here. By connecting you agree to the{" "}
            <a className="text-accent hover:underline" href="https://www.youtube.com/t/terms" target="_blank" rel="noreferrer">YouTube Terms of Service</a>. See the{" "}
            <a className="text-accent hover:underline" href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">Google Privacy Policy</a> and{" "}
            <a className="text-accent hover:underline" href="/privacy" target="_blank" rel="noreferrer">ours</a>. You can end the access here or in{" "}
            <a className="text-accent hover:underline" href="https://myaccount.google.com/permissions" target="_blank" rel="noreferrer">your Google account</a>.</p>
          <details className="mt-1 text-[13px]" open={!!v.own.clientId}>
            <summary className="cursor-pointer text-ink-soft">Use your own Google Cloud client (your own YouTube quota)</summary>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <Field label="Client ID" error={err.clientId}><Input value={v.own.clientId} onChange={(e) => setV({ ...v, own: { ...v.own, clientId: e.target.value } })} placeholder="…apps.googleusercontent.com" /></Field>
              <Field label="Client secret" hint={initial.own.clientSecret ? "Saved — type to replace" : undefined}><Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" /></Field>
            </div>
            <p className="mt-1 text-[12px] text-ink-soft">In Google Cloud: turn on YouTube Data API v3, make an OAuth client (Web), add the redirect URI <code>(this app&apos;s address)/api/video/google/callback</code>.</p>
          </details>
        </div>
      )}
      <div className="gbox grid gap-3 p-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <h3 className="font-semibold">Offer “Record video” on</h3>
          {VIDEO_ENTITIES.map((e) => <Checkbox key={e} label={ENTITY_LABEL[e]} checked={v.entities[e]} onChange={(x) => setV({ ...v, entities: { ...v.entities, [e]: x.target.checked } })} />)}
          <Checkbox label="New videos are shown to the customer" checked={v.showCustomerDefault} onChange={(e) => setV({ ...v, showCustomerDefault: e.target.checked })} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Field label="Longest video (minutes)" hint={v.channel === "platform" ? `Our channel allows up to ${platform.maxMinutes}` : undefined}><Input type="number" min={1} max={60} value={v.maxMinutes} onChange={(e) => setV({ ...v, maxMinutes: Number(e.target.value) })} className="!w-24" /></Field>
          <Field label="Largest file kept here (MB)"><Input type="number" min={5} max={90} value={v.storageMaxMb} onChange={(e) => setV({ ...v, storageMaxMb: Number(e.target.value) })} className="!w-24" /></Field>
        </div>
      </div>
      <div className="fixed inset-x-0 bottom-0 z-20 flex justify-end gap-2 border-t border-line-soft bg-white/95 px-4 py-2">
        <Button type="button" disabled={pending} onClick={() => save()} hotkey="Ctrl+S" data-hotkey="save">{pending ? "Saving…" : "Save"}</Button>
      </div>
    </div>
  );
}
