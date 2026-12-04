"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Badge, Button, Card, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { ConnectGuide } from "@/components/einv/ConnectGuide";
import { UsageBar, UsageNotice } from "@/components/einv/EinvUsage";
import type { CompanyEinvView } from "@/lib/services/uae-einv";
import { EINV_SUPPORT_LABEL, type EinvSupport } from "@/lib/uae/providers";
import { saveOwnProviderAction, testEinvProviderAction } from "./actions";

/**
 * Settings › UAE VAT & e-invoicing › Your provider — docs/37 §12 (mock-up: super-admin-einvoicing.html, "What the
 * company sees"). On Quikpair's provider: read only, nothing to set up. On its own provider: the keys, when Quikpair
 * left them to the company and didn't lock it.
 */
type V = NonNullable<CompanyEinvView>;

const status = (s: string) => s === "connected" ? <Badge tone="blue">Working</Badge> : s === "failing" ? <Badge tone="red">Sign-in failing</Badge> : s === "off" ? <Badge>Switched off</Badge> : <Badge>Not tried yet</Badge>;

export function ProviderCard({ v }: { v: V }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [providerId, setProviderId] = useState(String(v.provider?.id ?? ""));
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const chosen = v.providers.find((p) => String(p.id) === providerId) ?? null;
  const same = v.provider && String(v.provider.id) === providerId;

  const runTest = () => start(async () => {
    const r = await testEinvProviderAction({});
    if (!r.ok) { toast(r.error.message, "error"); return; }
    setTest(r.data); router.refresh();
  });
  const save = (fd: FormData) => start(async () => {
    const r = await saveOwnProviderAction({ providerId: Number(providerId), env: fd.get("env") === "test" ? "test" : "live",
      username: String(fd.get("username") ?? ""), participantId: String(fd.get("participantId") ?? ""), secret: String(fd.get("secret") ?? "") });
    if (!r.ok) { setErrors(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    setErrors({}); toast("Provider saved"); router.refresh();
  });

  if (v.mode === "off") return (
    <Card className="mt-3"><h2>Your e-invoicing provider</h2>
      <p className="text-[13px] text-ink-soft">Not set up yet. Quikpair support sets this up with you before your go-live date — ask them when you are ready.</p>
    </Card>
  );

  const head = (
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="!mb-0">Your e-invoicing provider</h2>
      {v.account && status(v.account.status)}
      {v.locked && <Badge>Set by Quikpair</Badge>}
    </div>
  );
  const facts = (
    <p className="mt-2 text-[13px]">
      {v.mode === "quikpair" ? <>Provided by <b>Quikpair</b> through <b>{v.provider?.name ?? "—"}</b></> : <>Your provider: <b>{v.provider?.name ?? "not chosen yet"}</b></>}
      {v.account && <> ({v.account.env === "live" ? "live" : "test"})</>}
      {v.participantId && <> · Peppol ID <b>{v.participantId}</b>{v.registration === "registered" ? " — registered" : ""}</>}
    </p>
  );
  const notes = <>
    {v.account?.lastError && <div className="mt-2"><Alert>{v.account.lastError}</Alert></div>}
    {v.account && v.account.problems.length > 0 && <div className="mt-2"><Alert>Bills can&apos;t be sent yet: {v.account.problems.join(" · ")}</Alert></div>}
    {test && <div className="mt-2"><Alert tone={test.ok ? "success" : "error"}>{test.message}</Alert></div>}
  </>;

  if (v.mode === "quikpair" || !v.canEdit) return (
    <Card className="mt-3">
      {head}{facts}
      <p className="mt-1 text-[13px] text-ink-soft">{v.mode === "quikpair"
        ? <>Nothing to set up: your bills to businesses and government {v.autoSend ? "are sent automatically when saved" : "are sent from the bill page"}.</>
        : <>Set up by Quikpair support. To change your provider or keys, ask support.</>}</p>
      {v.charges && v.charges.allowed !== null && (
        <div className="mt-3 flex flex-col gap-2">
          <h3 className="text-[13px] font-semibold">Your e-invoices</h3>
          <UsageBar c={v.charges} />
          <UsageNotice c={v.charges} />
        </div>
      )}
      {v.provider?.support === "test" && <p className="mt-1 text-[13px]">This is the practice provider: nothing is sent anywhere. Use it to try the flow before your real provider is connected.</p>}
      {v.registration !== "registered" && v.provider && v.provider.support !== "test" && <p className="mt-1 text-[13px]">One step only you can do: in <b>EmaraTax</b>, open <b>E-INVOICING</b> and choose <b>{v.provider.name}</b> as your service provider.</p>}
      {notes}
      {v.account && <div className="mt-3"><Button variant="secondary" disabled={pending} onClick={runTest}>Test connection</Button></div>}
    </Card>
  );

  return (
    <Card className="mt-3">
      {head}{facts}
      <form onSubmit={(e) => { e.preventDefault(); save(new FormData(e.currentTarget)); }} className="mt-2 flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <Field label="Your provider (the one you chose in EmaraTax)" required error={errors.providerId}>
            <Select value={providerId} onChange={(e) => setProviderId(e.target.value)}>
              <option value="">Choose…</option>
              {v.providers.map((p) => <option key={p.id} value={p.id} disabled={p.support === "not_supported"}>{p.name} — {p.support === "not_supported" ? "not supported by Quikpair" : EINV_SUPPORT_LABEL[p.support as EinvSupport] ?? p.support}</option>)}
            </Select>
          </Field>
          <Field label="Mode"><Select name="env" defaultValue={v.account?.env ?? "live"}><option value="live">Live</option><option value="test">Test</option></Select></Field>
          {chosen?.fields.map((f) => f.key === "secret"
            ? <Field key={f.key} label={f.label} required={!(same && v.account?.hasSecret)} error={errors.secret} hint={same && v.account?.hasSecret ? "Saved — leave blank to keep it" : "Saved sealed; never shown again"}><Input name="secret" type="password" autoComplete="new-password" /></Field>
            : f.key === "username" ? <Field key={f.key} label={f.label}><Input name="username" defaultValue={same ? v.account?.username : ""} /></Field>
            : f.key === "participantId" ? <Field key={f.key} label={f.label}><Input name="participantId" defaultValue={same ? v.account?.participantId : ""} /></Field> : null)}
        </div>
        {chosen && chosen.support === "unchecked" && <p className="text-[12.5px] text-ink-soft">Quikpair hasn&apos;t checked this provider yet — ask support to set up its connection before your bills can go.</p>}
        <ConnectGuide adapter={chosen?.adapter} />
        {notes}
        <div className="flex gap-2"><Button type="submit" disabled={pending || !providerId}>Save</Button><Button type="button" variant="secondary" disabled={pending || !v.account} onClick={runTest}>Test connection</Button></div>
        <p className="text-[12.5px] text-ink-soft">Only the fields your provider needs are shown. The list and what each provider needs are kept by Quikpair.</p>
      </form>
    </Card>
  );
}
