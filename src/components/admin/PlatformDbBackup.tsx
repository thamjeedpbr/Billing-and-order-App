"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Checkbox, Choice, Field, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { Box, Empty, Pill } from "@/components/admin/ui";
import { useGdriveResult } from "@/components/files/useGdriveResult";
import { fmtBytes } from "@/lib/format-bytes";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { STORAGE_PRESETS } from "@/lib/files/presets";
import {
  addPlatformDefaultStore, addPlatformStore, platformBackupNow, removePlatformPlace, savePlatformPassphrase, testPlatformPlace,
  type PlatformDbBackupView,
} from "@/lib/services/platform-backup-admin";

/** Super admin › Storage › Platform backup — docs/31 §A5. */
export function PlatformDbBackup({ v }: { v: PlatformDbBackupView }) {
  useGdriveResult();
  const router = useRouter();
  const tz = useTimeZone();
  const { ask, confirmDialog } = useConfirm();
  const [modal, setModal] = useState<"store" | "passphrase" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (what: string, fn: () => Promise<{ ok: boolean; error?: { message: string } }>, said: string) => {
    setBusy(what);
    const r = await fn();
    setBusy(null);
    if (!r.ok) { toast(r.error!.message, "error"); return; }
    toast(said); router.refresh();
  };
  const ready = v.hasPassphrase && v.places.length > 0;
  return (
    <Box title={<>Platform backup<span className="ml-auto flex gap-2">
      <Button type="button" variant="secondary" onClick={() => setModal("passphrase")}>{v.hasPassphrase ? "Change passphrase" : "Set passphrase"}</Button>
      <Button type="button" disabled={!ready || busy !== null} onClick={() => act("now", () => platformBackupNow({}), "Backup started — it appears below in a few minutes")}>Back up now</Button>
    </span></>} pad>
      <div className="flex flex-col gap-3">
        <p className="text-[12.5px] text-ink-soft">The main database itself — plans, payments, where each company&apos;s data is, sign-ins and the companies kept in it — every day, encrypted, to every place below. Each copy is read back and opened before it counts.</p>
        {!v.hasPassphrase && <p className="rounded-lg bg-brand-soft px-3 py-2 text-[13px]">Set a passphrase to start. Keep it outside this app: if the database is lost, nothing else opens the copies.</p>}
        {v.places.length === 0 ? <Empty>No place yet, so nothing is backed up.</Empty> : (
          <div className="overflow-x-auto"><table className="dt">
            <thead><tr><th>Saved to</th><th>Last good copy</th><th></th></tr></thead>
            <tbody>{v.places.map((p) => (
              <tr key={p.slot}>
                <td><b>{p.label}</b><div className="text-[12px] text-ink-soft">{p.detail}</div>{p.lastError && <div className="text-[12px] text-stop">{p.lastError}</div>}</td>
                <td className="whitespace-nowrap">{p.lastOkAt ? fmtDateTime(p.lastOkAt, tz) : <span className="text-ink-soft">—</span>}</td>
                <td className="whitespace-nowrap text-right">
                  <Button type="button" variant="secondary" disabled={busy !== null} onClick={() => act(p.slot, () => testPlatformPlace({ slot: p.slot }), "Works: a test file was saved and deleted")}>Test</Button>{" "}
                  <Button type="button" variant="secondary" disabled={busy !== null} onClick={async () => {
                    if (!(await ask({ title: "Stop backing up to this place?", message: "Copies already there are left as they are.", confirmLabel: "Remove" }))) return;
                    await act(p.slot, () => removePlatformPlace({ slot: p.slot }), "Removed");
                  }}>Remove</Button>
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        <div className="flex flex-wrap gap-2">
          {v.gdriveReady
            ? <Button type="button" variant="secondary" onClick={() => window.location.assign("/api/backups/google/start?platform=1")}>+ Google Drive</Button>
            : <Button type="button" variant="secondary" onClick={() => router.push("/admin/google-drive")}>+ Google Drive (set up first)</Button>}
          <Button type="button" variant="secondary" onClick={() => setModal("store")}>+ S3-type store</Button>
          {!v.places.some((p) => p.label === "The default store") && <Button type="button" variant="secondary" disabled={busy !== null} onClick={() => act("files", () => addPlatformDefaultStore({}), "Added")}>+ The default store</Button>}
        </div>
        {v.runs.length > 0 && (
          <div className="max-h-[320px] overflow-auto"><table className="dt">
            <thead><tr><th>When</th><th>Place</th><th>Result</th><th className="num">Size</th><th></th></tr></thead>
            <tbody>{v.runs.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap">{fmtDateTime(r.at, tz)}</td>
                <td>{r.place}</td>
                <td>{r.status === "ok" ? <Pill tone="blue">Checked</Pill> : r.status === "failed" ? <Pill tone="redsoft">Failed</Pill> : <Pill tone="soft">Running</Pill>}<div className="text-[12px] text-ink-soft">{r.note}</div></td>
                <td className="num">{fmtBytes(r.bytes ?? 0)}</td>
                <td className="text-right">{r.status === "ok" && <a className="font-medium text-brand hover:underline" href={`/api/admin/backups/platform/${r.id}`} download>Download</a>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        <p className="border-t border-line pt-2 text-[12px] text-ink-soft">To restore you need three things kept outside this server: the file, the passphrase, and the server&apos;s <code>DB_CRED_KEY</code> (it opens saved passwords and database addresses). Steps are in docs/31 §A5.</p>
      </div>
      {modal === "passphrase" && <PassphraseModal has={v.hasPassphrase} onClose={() => setModal(null)} />}
      {modal === "store" && <StoreModal onClose={() => setModal(null)} />}
      {confirmDialog}
    </Box>
  );
}

function PassphraseModal({ has, onClose }: { has: boolean; onClose: () => void }) {
  const router = useRouter();
  const [pass, setPass] = useState("");
  const [made, setMade] = useState<string | null>(null);
  const [error, setError] = useState<string[] | undefined>();
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setError(undefined);
    const r = await savePlatformPassphrase({ passphrase: pass || null });
    setBusy(false);
    if (!r.ok) { setError(r.error.fieldErrors?.passphrase); toast(r.error.message, "error"); return; }
    router.refresh();
    if (r.data.passphrase) { setMade(r.data.passphrase); return; }
    toast("Saved"); onClose();
  };
  return (
    <Modal title={made ? "Write down the passphrase" : "Passphrase for the platform backup"} onClose={onClose}>
      {made ? (
        <div className="flex flex-col gap-3">
          <p className="select-all rounded-lg bg-zebra px-3 py-2.5 text-center font-mono text-[16px] font-semibold tracking-wide">{made}</p>
          <p className="text-[12.5px] text-ink-soft">It is shown only now. Keep it outside this app, for example in your password manager.</p>
          <div className="flex justify-end"><Button type="button" onClick={onClose}>I have written it down</Button></div>
        </div>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="flex flex-col gap-3" data-hotkey-form>
          <Field label="Passphrase" error={error} hint="At least 12 characters. Leave blank and one is made for you (shown once)."><Input type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="new-password" /></Field>
          {has && <p className="text-[12px] text-ink-soft">Copies made before keep the old passphrase: keep that one too.</p>}
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button></div>
        </form>
      )}
    </Modal>
  );
}

function StoreModal({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [preset, setPreset] = useState("r2");
  const pre = STORAGE_PRESETS.find((x) => x.key === preset) ?? STORAGE_PRESETS[STORAGE_PRESETS.length - 1]!;
  const [f, setF] = useState({ endpoint: "", region: pre.region, bucket: "", prefix: "", accessKeyId: "", secret: "" });
  const [pathStyle, setPathStyle] = useState(pre.pathStyle);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((v) => ({ ...v, [k]: e.target.value }));
  const pick = (k: string) => { setPreset(k); const x = STORAGE_PRESETS.find((y) => y.key === k); if (x) { setPathStyle(x.pathStyle); setF((v) => ({ ...v, region: x.region })); } };
  const save = async () => {
    setBusy(true); setErrors({});
    const r = await addPlatformStore({ preset, ...f, pathStyle });
    setBusy(false);
    if (!r.ok) { setErrors((r.error.fieldErrors ?? {}) as Record<string, string[]>); toast(r.error.message, "error"); return; }
    toast("Added"); router.refresh(); onClose();
  };
  return (
    <Modal title="Add a store" onClose={onClose} width="w-[660px]">
      <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="flex flex-col gap-3" data-hotkey-form>
        <div className="flex flex-wrap gap-1.5">{STORAGE_PRESETS.map((x) => <Choice key={x.key} on={preset === x.key} onClick={() => pick(x.key)}>{x.label}</Choice>)}</div>
        <p className="rounded-lg bg-brand-soft px-3 py-2 text-[12.5px] text-accent-2">{pre.hint}</p>
        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="sm:col-span-2"><Field label="Address (endpoint)" error={errors.endpoint} required><Input value={f.endpoint} onChange={set("endpoint")} placeholder={pre.endpoint} spellCheck={false} autoComplete="off" className="font-mono" /></Field></div>
          <Field label="Region" error={errors.region}><Input value={f.region} onChange={set("region")} spellCheck={false} autoComplete="off" className="font-mono" /></Field>
          <Field label="Bucket" error={errors.bucket} required><Input value={f.bucket} onChange={set("bucket")} spellCheck={false} autoComplete="off" className="font-mono" /></Field>
          <Field label="Folder in the bucket" error={errors.prefix} hint="Blank = quikpair-backups"><Input value={f.prefix} onChange={set("prefix")} spellCheck={false} autoComplete="off" className="font-mono" /></Field>
          <Field label="Access key ID" error={errors.accessKeyId} required><Input value={f.accessKeyId} onChange={set("accessKeyId")} spellCheck={false} autoComplete="off" className="font-mono" /></Field>
          <div className="sm:col-span-2"><Field label="Secret access key" error={errors.secret} required><Input type="password" value={f.secret} onChange={set("secret")} autoComplete="new-password" className="font-mono" /></Field></div>
          <Checkbox label="Path-style addresses (endpoint/bucket/file)" checked={pathStyle} onChange={(e) => setPathStyle(e.target.checked)} />
        </div>
        <div className="flex justify-end gap-2 border-t border-line-soft pt-3"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Testing and saving…" : "Save"}</Button></div>
      </form>
    </Modal>
  );
}
