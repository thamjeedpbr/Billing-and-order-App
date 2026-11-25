"use client";
import Link from "next/link";
import { useState } from "react";
import { Badge, Button, Choice, Field, Input, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { useTimeZone } from "@/components/phone/CountryContext";
import { fmtDate, fmtDateTime } from "@/lib/format";
import type { ActionResult } from "@/lib/validation/common";
import type { StoreKeyRow } from "@/lib/services/store-keys";
import { createStoreKeyAction, revokeStoreKeyAction, updateStoreKeyAction } from "@/app/(app)/store/actions";
import { Note, fieldError, useRun } from "./StoreUI";

/** docs/27 §5a — Store API keys (mock-up screens 7–8): the list, Make a key (shown once), Edit, Revoke. */

const CHANNEL = { website: "Website", android: "Android app", ios: "iPhone app", other: "Other" } as const;

export function StoreKeysTable({ keys, errorsHref, openId }: { keys: StoreKeyRow[]; errorsHref: string; openId: number | null }) {
  const tz = useTimeZone();
  const [editing, setEditing] = useState<StoreKeyRow | null>(null);
  const { run, busy } = useRun();
  const { ask, confirmDialog } = useConfirm();
  const revoke = async (k: StoreKeyRow) => {
    if (!(await ask({ title: `Revoke "${k.name}"?`, message: "Every call with this key is refused straight away. A website or app still using it stops showing products until it gets a new key. This can't be undone.", confirmLabel: "Revoke key" }))) return;
    await run(() => revokeStoreKeyAction({ id: k.id }), "Key revoked");
  };
  return (
    <div className="overflow-x-auto rounded-[10px] border border-line bg-white">
      <table className="dt w-full">
        <thead><tr><th>Key</th><th>Mode</th><th>Allowed web addresses</th><th>Last used</th><th className="num">Calls</th><th className="w-52" /></tr></thead>
        <tbody>
          {keys.length === 0 && <tr><td colSpan={6} className="py-10 text-center text-ink-soft">No keys yet. Make one for your developer: a test key to build with, a live key for the real shop.</td></tr>}
          {keys.map((k) => (
            <tr key={k.id} data-selected={openId === k.id ? "true" : undefined} className={k.revokedAt ? "opacity-55" : ""}>
              <td><b className="font-semibold text-brand">{k.name}</b><span className="block font-mono text-[12px] text-ink-soft">{k.keyPrefix} · {CHANNEL[k.channel]}</span></td>
              <td>{k.mode === "live" ? <Badge tone="blue">Live</Badge> : <Badge tone="green">Test</Badge>}</td>
              <td className="text-[13px]">
                {k.allowedOrigins.map((o) => <span key={o} className="block font-mono text-[12.5px]">{o}</span>)}
                {k.mode === "test" && <span className="block text-ink-soft">any localhost port</span>}
                {k.mode === "live" && k.allowedOrigins.length === 0 && <span className="text-ink-soft">none: apps and servers only</span>}
              </td>
              <td className="whitespace-nowrap">{k.lastUsedAt ? fmtDateTime(k.lastUsedAt, tz) : <span className="text-ink-soft">never</span>}</td>
              <td className="num tabular-nums">{Number(k.callsCount).toLocaleString("en-IN")}</td>
              <td className="whitespace-nowrap text-right text-[13px]">
                {k.revokedAt ? <Badge>Revoked {fmtDate(k.revokedAt, tz)}</Badge> : <>
                  <button type="button" onClick={() => setEditing(k)} className="font-medium text-accent">Edit</button>
                  <Link href={errorsHref.replace("__ID__", String(k.id))} scroll={false} className="ml-3 font-medium text-accent">Refused calls</Link>
                  <button type="button" disabled={busy} onClick={() => revoke(k)} className="ml-3 font-medium text-stop">Revoke</button>
                </>}
                {k.revokedAt && <Link href={errorsHref.replace("__ID__", String(k.id))} scroll={false} className="ml-3 font-medium text-accent">Refused calls</Link>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {editing && <EditKey k={editing} onClose={() => setEditing(null)} />}
      {confirmDialog}
    </div>
  );
}

const lines = (v: string) => v.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);

function EditKey({ k, onClose }: { k: StoreKeyRow; onClose: () => void }) {
  const [name, setName] = useState(k.name);
  const [origins, setOrigins] = useState(k.allowedOrigins.join("\n"));
  const [res, setRes] = useState<ActionResult<unknown> | null>(null);
  const { run, busy } = useRun();
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await run(() => updateStoreKeyAction({ id: k.id, name, allowedOrigins: lines(origins) }), "Key saved");
    setRes(r);
    if (r.ok) onClose();
  };
  return (
    <Modal title={`Edit ${k.name}`} onClose={onClose}>
      <form onSubmit={save} className="flex flex-col gap-3">
        <Field label="Name" error={fieldError(res, "name")}><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} /></Field>
        <Origins mode={k.mode} value={origins} onChange={setOrigins} error={fieldError(res, "allowedOrigins")} />
        <p className="text-[12.5px] text-ink-soft">Changes apply to the next call. The key itself stays the same.</p>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>Save</Button></div>
      </form>
    </Modal>
  );
}

function Origins({ mode, value, onChange, error }: { mode: "test" | "live"; value: string; onChange: (v: string) => void; error?: string[] }) {
  return (
    <Field label="Allowed web addresses (one per line, up to 10)" error={error}
      hint={mode === "live" ? "Like https://shop.example.com, https only, no paths. Calls from a browser on any other address are refused. Apps and servers send no address, so they work with the key alone."
        : "Test keys also work from any localhost port, so a developer's own machine needs no line here. Add a staging address if there is one."}>
      <Textarea rows={3} value={value} onChange={(e) => onChange(e.target.value)} placeholder={mode === "live" ? "https://shop.example.com\nhttps://www.shop.example.com" : "https://staging.shop.example.com"} className="font-mono !text-[13px]" spellCheck={false} />
    </Field>
  );
}

export function MakeKeyButton({ apiBase }: { apiBase: string }) {
  const [open, setOpen] = useState(false);
  return (<>
    <Button type="button" hotkey="F2" data-hotkey="new" onClick={() => setOpen(true)}>+ Make a key</Button>
    {open && <MakeKey apiBase={apiBase} onClose={() => setOpen(false)} />}
  </>);
}

function MakeKey({ apiBase, onClose }: { apiBase: string; onClose: () => void }) {
  const [f, setF] = useState({ name: "", channel: "website" as StoreKeyRow["channel"], mode: "test" as "test" | "live", origins: "" });
  const [made, setMade] = useState<{ key: string; name: string; mode: "test" | "live" } | null>(null);
  const [res, setRes] = useState<ActionResult<unknown> | null>(null);
  const [copied, setCopied] = useState(false);
  const { run, busy } = useRun();
  const { ask, confirmDialog } = useConfirm();
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));

  const make = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await run(() => createStoreKeyAction({ name: f.name, channel: f.channel, mode: f.mode, allowedOrigins: lines(f.origins) }));
    setRes(r);
    if (r.ok) setMade({ key: r.data.key, name: f.name, mode: f.mode });
  };
  const copy = async () => {
    if (!made) return;
    try { await navigator.clipboard.writeText(made.key); setCopied(true); toast("Key copied"); } catch { toast("Couldn't copy: select the key and copy it", "error"); }
  };
  // closing before copying loses the key for good, so ask first
  const close = async () => {
    if (made && !copied && !(await ask({ title: "Close without copying?", message: "The key can't be shown again. If you didn't copy it, you'll have to revoke it and make another.", confirmLabel: "Close anyway" }))) return;
    onClose();
  };

  if (made) return (
    <Modal title={<span className="flex items-center gap-2">{made.name} {made.mode === "live" ? <Badge tone="blue">Live</Badge> : <Badge tone="green">Test</Badge>}</span>} onClose={close} width="w-[600px]">
      <div className="flex flex-col gap-3 text-[14px]">
        <p><b>Copy this key now.</b> It&apos;s shown only this once.</p>
        <div className="flex items-center gap-2 rounded-lg border-2 border-brand bg-brand-soft px-3 py-2.5">
          <code className="min-w-0 flex-1 select-all break-all font-mono text-[13.5px]">{made.key}</code>
          <Button type="button" className="!h-8 !px-3" onClick={copy}>{copied ? "Copied" : "Copy"}</Button>
        </div>
        <div className="rounded-md bg-stop-soft px-2.5 py-2 text-[13px] text-stop">Lost it? Revoke it and make a new one. Nobody can show it again, not even support.</div>
        <div className="flex flex-col gap-1"><span className="text-[13.5px] font-medium text-ink-soft">Give your developer</span>
          <pre className="whitespace-pre-wrap break-all rounded-md border border-line bg-zebra px-2.5 py-2 font-mono text-[12px]">{`X-Store-Key: ${made.key.slice(0, 16)}…\nAPI: ${apiBase}/api/store/v1\nOpenAPI: ${apiBase}/api/store/v1/openapi.json`}</pre></div>
        <div className="flex justify-end"><Button type="button" onClick={close}>{copied ? "I've copied it" : "Done"}</Button></div>
      </div>
      {confirmDialog}
    </Modal>
  );

  return (
    <Modal title="Make a store key" onClose={onClose} width="w-[600px]">
      <form onSubmit={make} className="flex flex-col gap-3">
        <div className="grid grid-cols-[1fr_180px] gap-2">
          <Field label="Name" error={fieldError(res, "name")} hint="So you know which shop front uses it"><Input autoFocus value={f.name} onChange={(e) => set({ name: e.target.value })} maxLength={60} placeholder="e.g. Main website" /></Field>
          <Field label="Used by"><Select value={f.channel} onChange={(e) => set({ channel: e.target.value as StoreKeyRow["channel"] })}>{Object.entries(CHANNEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-[13.5px] font-medium text-ink-soft">Mode</span>
          <div className="grid grid-cols-2 gap-1.5">
            <Choice tall on={f.mode === "test"} onClick={() => set({ mode: "test" })}><span>Test</span><span className="text-[12px] font-normal text-ink-soft">Works while the store is off, and from localhost</span></Choice>
            <Choice tall on={f.mode === "live"} onClick={() => set({ mode: "live" })}><span>Live</span><span className="text-[12px] font-normal text-ink-soft">The real shop; only while the store is on</span></Choice>
          </div>
        </div>
        <Origins mode={f.mode} value={f.origins} onChange={(v) => set({ origins: v })} error={fieldError(res, "allowedOrigins")} />
        <Note>A key inside a website is visible to anyone who opens the page. That&apos;s expected: it only reads what the shop front shows, never bills, customers or costs.</Note>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy || !f.name.trim()}>Make key</Button></div>
      </form>
    </Modal>
  );
}
