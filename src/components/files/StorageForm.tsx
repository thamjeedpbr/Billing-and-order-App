"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Checkbox, Choice, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { useTimeZone } from "@/components/phone/CountryContext";
import { fmtDateTime } from "@/lib/format";
import { STORAGE_PRESETS } from "@/lib/files/presets";
import type { StorageView } from "@/lib/files/manage";
import {
  retryBusinessCopy, retryPlatformCopy, saveBusinessStorage, savePlatformStorage, stopBusinessCopy, stopPlatformCopy, testBusinessStorage, testPlatformStorage,
} from "@/lib/services/storage-admin";
import { adminRetryCopy, adminSaveStorage, adminStopCopy, adminTestStorage } from "@/lib/services/storage-backup-admin";

/** platform = Super admin › Storage · business = Settings › Storage · admin = Super admin › business › Storage & backup */
type Mode = "platform" | "business" | "admin";
type Provider = StorageView["provider"];

/**
 * docs/12 §6b — one form for both screens. Platform: the server's Supabase Storage or an S3-compatible store.
 * Business: the platform's default or a store of its own. Save tests the store first; a change of store copies the files.
 */
export function StorageForm({ mode, view, defaultLabel, businessId }: { mode: Mode; view: StorageView; defaultLabel: string; businessId?: number }) {
  const router = useRouter();
  const tz = useTimeZone();
  const { ask, confirmDialog } = useConfirm();
  const bid = businessId ?? 0;
  type Body = Parameters<typeof saveBusinessStorage>[0];
  const p = mode === "platform"
    ? { save: savePlatformStorage, test: testPlatformStorage, retry: retryPlatformCopy, stop: stopPlatformCopy }
    : mode === "admin"
      ? { save: (b: Body) => adminSaveStorage({ ...(b as object), businessId: bid }), test: (b: Body) => adminTestStorage({ ...(b as object), businessId: bid }), retry: () => adminRetryCopy({ businessId: bid }), stop: () => adminStopCopy({ businessId: bid }) }
      : { save: saveBusinessStorage, test: testBusinessStorage, retry: retryBusinessCopy, stop: stopBusinessCopy };
  const [provider, setProvider] = useState<Provider>(view.provider);
  const [preset, setPreset] = useState(view.preset ?? "r2");
  const [f, setF] = useState({ endpoint: view.endpoint ?? "", region: view.region ?? "", bucket: view.bucket ?? "", accessKeyId: view.accessKeyId ?? "", secret: "" });
  const [pathStyle, setPathStyle] = useState(view.pathStyle);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState<"save" | "test" | "copy" | null>(null);
  const pre = STORAGE_PRESETS.find((x) => x.key === preset) ?? STORAGE_PRESETS[STORAGE_PRESETS.length - 1]!;
  const s3 = provider === "s3";
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((v) => ({ ...v, [k]: e.target.value }));
  const body = () => ({ provider, preset: s3 ? preset : null, ...(s3 ? { ...f, secret: f.secret || null } : {}), pathStyle });

  const pickPreset = (k: string) => {
    setPreset(k);
    const x = STORAGE_PRESETS.find((y) => y.key === k);
    if (x) { setPathStyle(x.pathStyle); if (!f.region) setF((v) => ({ ...v, region: x.region })); }
  };
  const run = async (what: "save" | "test") => {
    setBusy(what); setErrors({});
    const r = await (what === "save" ? p.save(body()) : p.test(body()));
    setBusy(null);
    if (!r.ok) { setErrors((r.error.fieldErrors ?? {}) as Record<string, string[]>); toast(r.error.message, "error"); return; }
    if (what === "test") { toast("Connection works: a test file was saved, read, listed and deleted"); return; }
    toast((r.data as { moved: boolean }).moved ? "Saved. Files are being copied to the new store in the background." : "Saved");
    setF((v) => ({ ...v, secret: "" })); router.refresh();
  };
  const copyAction = async (which: "retry" | "stop") => {
    if (which === "stop" && !(await ask({ title: "Stop copying files?", message: "Files not copied yet stay in the store before and won't show in the app any more.", confirmLabel: "Stop copying" }))) return;
    setBusy("copy");
    const r = await (which === "retry" ? p.retry({}) : p.stop({}));
    setBusy(null);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast(which === "retry" ? "Copying again" : "Stopped"); router.refresh();
  };

  const choices: Array<{ v: Provider; label: string; hint: string }> = mode === "platform"
    ? [{ v: "supabase", label: "Supabase Storage", hint: "The server's own Supabase project (buckets products, attachments, exports, statements)" }, { v: "s3", label: "S3-compatible store", hint: "Cloudflare R2, Amazon S3, Backblaze B2, Wasabi, Spaces, MinIO…" }]
    : mode === "admin"
      ? [{ v: "platform", label: "Platform default", hint: `The default store: ${defaultLabel}` }, { v: "s3", label: "Its own store", hint: "The business's own Cloudflare R2, Amazon S3, Supabase, Backblaze, Wasabi or Spaces bucket" }]
      : [{ v: "platform", label: "Quikpair's storage", hint: `The default: ${defaultLabel}` }, { v: "s3", label: "Our own store", hint: "Your own Cloudflare R2, Amazon S3, Supabase, Backblaze, Wasabi or Spaces bucket" }];

  return (
    <form onSubmit={(e) => { e.preventDefault(); void run("save"); }} className="flex flex-col gap-3" data-hotkey-form>
      {view.copying && (
        <Alert tone={view.copyStatus === "failed" ? "error" : "info"}>
          <div className="flex flex-wrap items-center gap-2">
            <span>{view.copyStatus === "failed" ? `Copying files from the store before stopped: ${view.copyError ?? "unknown error"}` : `Copying files from the store before… ${view.copyCopied} copied so far. Files not copied yet are still shown from there.`}</span>
            <span className="ml-auto flex gap-2">
              {view.copyStatus === "failed" && <Button type="button" variant="secondary" disabled={busy !== null} onClick={() => copyAction("retry")}>Try again</Button>}
              <Button type="button" variant="secondary" disabled={busy !== null} onClick={() => copyAction("stop")}>Stop copying</Button>
            </span>
          </div>
        </Alert>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        {choices.map((c) => (
          <Choice key={c.v} on={provider === c.v} onClick={() => setProvider(c.v)} tall>
            <span className="block text-[13px] font-semibold">{c.label}</span>
            <span className="block text-[12px] text-ink-soft">{c.hint}</span>
          </Choice>
        ))}
      </div>
      {errors.provider && <Alert>{errors.provider[0]}</Alert>}
      {s3 && (
        <div className="grid gap-2.5 sm:grid-cols-2">
          <Field label="Kind of store">
            <Select value={preset} onChange={(e) => pickPreset(e.target.value)}>
              {STORAGE_PRESETS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
            </Select>
          </Field>
          <p className="self-end pb-1 text-[12px] text-ink-soft">{pre.hint}</p>
          <Field label="Address (endpoint)" error={errors.endpoint} required hint={`Like ${pre.endpoint}`}>
            <Input value={f.endpoint} onChange={set("endpoint")} placeholder={pre.endpoint} spellCheck={false} autoComplete="off" className="font-mono" />
          </Field>
          <Field label="Bucket" error={errors.bucket} required hint="Create it first in the store's console; keep it private">
            <Input value={f.bucket} onChange={set("bucket")} placeholder="quikpair-files" spellCheck={false} autoComplete="off" className="font-mono" />
          </Field>
          <Field label="Region" error={errors.region} hint={`R2: auto · this kind: ${pre.region}`}>
            <Input value={f.region} onChange={set("region")} placeholder={pre.region} spellCheck={false} autoComplete="off" className="font-mono" />
          </Field>
          <Field label="Access key ID" error={errors.accessKeyId} required>
            <Input value={f.accessKeyId} onChange={set("accessKeyId")} spellCheck={false} autoComplete="off" className="font-mono" />
          </Field>
          <Field label="Secret access key" error={errors.secret} required={!view.secretSaved} hint={view.secretSaved ? "Saved — leave blank to keep it" : undefined}>
            <Input type="password" value={f.secret} onChange={set("secret")} placeholder={view.secretSaved ? "•••••••••••• — type to replace" : ""} autoComplete="new-password" className="font-mono" />
          </Field>
          <div className="self-end pb-1.5">
            <Checkbox label="Path-style addresses (endpoint/bucket/file)" checked={pathStyle} onChange={(e) => setPathStyle(e.target.checked)} />
          </div>
        </div>
      )}
      <p className="text-[12px] text-ink-soft">
        Save first saves a small test file, reads it back, lists it and deletes it. When the store changes, existing files are copied across in the background (nothing is deleted from the old store).
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={busy !== null}>{busy === "save" ? "Testing and saving…" : "Save"}</Button>
        {s3 && <Button type="button" variant="secondary" disabled={busy !== null} onClick={() => run("test")}>{busy === "test" ? "Testing…" : "Test connection"}</Button>}
        {view.lastCheckedAt && <span className="text-[12px] text-ink-soft">Last tested OK {fmtDateTime(view.lastCheckedAt, tz)}</span>}
      </div>
      {confirmDialog}
    </form>
  );
}
