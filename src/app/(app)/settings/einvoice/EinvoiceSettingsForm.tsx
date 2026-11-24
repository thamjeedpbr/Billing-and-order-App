"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Badge, Button, Card, Checkbox, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import type { EinvoiceSettings } from "@/lib/services/einvoice";
import { saveEinvoiceSettingsAction } from "./actions";
import { einvoiceBulkAction } from "@/app/(app)/sales/[id]/einvoice-actions";

type Loc = { id: number; name: string; state: string | null; problems: string[] };
type Overview = { due: number; done: number; failed: number; ewb: number };

/**
 * Settings › GST e-invoice & e-way bill: whether the business e-invoices, how (portal files or the API of its GSP),
 * the e-way bill limit and default transport, and whether each shop's address is good enough for the IRP.
 */
export function EinvoiceSettingsForm({ settings, hasSecret, hasPassword, gstin, gstinOk, locations, overview }: {
  settings: EinvoiceSettings; hasSecret: boolean; hasPassword: boolean; gstin: string; gstinOk: boolean; locations: Loc[]; overview: Overview;
}) {
  const router = useRouter();
  const [f, setF] = useState({ ...settings, clientSecret: "", password: "" });
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [pending, start] = useTransition();
  const txt = (k: "apiBase" | "ewbApiBase" | "clientId" | "username" | "clientSecret" | "password" | "ewbTransporterId" | "ewbTransporterName") =>
    ({ value: f[k], onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });
  const save = () => start(async () => {
    const { clientSecretSealed: _a, passwordSealed: _b, ...input } = f;
    void _a; void _b;
    const r = await saveEinvoiceSettingsAction({ ...input, ewbLimit: Number(f.ewbLimit) || 50000 });
    if (!r.ok) { setErrors(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    setErrors({}); setF({ ...f, clientSecret: "", password: "" }); toast("E-invoice settings saved"); router.refresh();
  });

  const [skipped, setSkipped] = useState<Array<{ id: number; docNo: string; problems: string[] }>>([]);
  const bulk = () => start(async () => {
    const r = await einvoiceBulkAction({ days: 30 });
    if (!r.ok) { toast(r.error.message, "error"); return; }
    setSkipped(r.data.skipped);
    if (!r.data.count) { toast(r.data.skipped.length ? "Every bill that needs an IRN has a problem — see the list" : "No bills need an IRN"); return; }
    const url = URL.createObjectURL(new Blob([r.data.json], { type: "application/json" }));
    const a = document.createElement("a"); a.href = url; a.download = `einvoice-bulk-${new Date().toISOString().slice(0, 10)}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`${r.data.count} bills in the file — upload it under e-Invoice › Bulk Upload`);
  });

  return (
    <div className="grid items-start gap-3 lg:grid-cols-2">
      <Card className="flex flex-col gap-3">
        <h2 className="font-bold">E-invoice (IRN)</h2>
        <div className="text-[12.5px]">GSTIN: <b>{gstin || "—"}</b> {gstinOk ? <Badge tone="green">valid</Badge> : <Badge tone="red">{gstin ? "not a valid GSTIN" : "missing"}</Badge>} <span className="text-ink-soft">(Settings › Business)</span></div>
        <Checkbox label="We must e-invoice (aggregate turnover above ₹5 crore in any year since 2017-18)" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />
        {f.enabled && <>
          <Field label="Aggregate turnover" hint="₹10 crore and above: the IRP refuses bills more than 30 days old.">
            <Select value={f.aato} onChange={(e) => setF({ ...f, aato: e.target.value as EinvoiceSettings["aato"] })}>
              <option value="5-10">₹5 – 10 crore</option><option value="10-500">₹10 – 500 crore</option><option value="500+">Above ₹500 crore (B2C bills also need a dynamic QR)</option>
            </Select>
          </Field>
          <Field label="How IRNs are made">
            <Select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value as EinvoiceSettings["mode"] })}>
              <option value="portal">Portal — download the JSON, upload it on einvoice1.gst.gov.in, bring the IRN back</option>
              <option value="api">API — the app sends each bill through your GSP (or NIC direct)</option>
            </Select>
          </Field>
          {f.mode === "portal" && <Alert tone="info">On the sale page use <b>E-invoice › Download JSON</b> (or the bulk file for many bills), upload it under e-Invoice › Bulk Upload, then paste the IRN, Ack no and Ack date back. For the signed QR on the print, use the API mode.</Alert>}
          {f.mode === "api" && <>
            <Field label="Environment"><Select value={f.env} onChange={(e) => setF({ ...f, env: e.target.value as EinvoiceSettings["env"] })}><option value="sandbox">Sandbox (test)</option><option value="production">Production (live)</option></Select></Field>
            <Field label="E-invoice API address" required error={errors.apiBase} hint="From your GSP, or NIC's after API registration (needs whitelisted IPs)."><Input {...txt("apiBase")} placeholder="https://…" /></Field>
            <Field label="E-way bill API address" error={errors.ewbApiBase} hint="Only for e-way bills without an IRN (B2C, delivery challans). Blank = same as above."><Input {...txt("ewbApiBase")} placeholder="https://…" /></Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Client ID" required error={errors.clientId}><Input {...txt("clientId")} autoComplete="off" /></Field>
              <Field label="Client secret" required error={errors.clientSecret} hint={hasSecret ? "Saved — leave blank to keep" : undefined}><Input type="password" {...txt("clientSecret")} autoComplete="new-password" /></Field>
              <Field label="API user name" required error={errors.username} hint="Made on the IRP under API Registration › Create API user."><Input {...txt("username")} autoComplete="off" /></Field>
              <Field label="API password" required error={errors.password} hint={hasPassword ? "Saved — leave blank to keep" : undefined}><Input type="password" {...txt("password")} autoComplete="new-password" /></Field>
            </div>
            <Alert tone="info">Sending through the API is switched on after a sandbox test with these credentials. Until then, use the JSON files on the sale page — they work the same with either setting.</Alert>
          </>}
          <div className="flex flex-wrap gap-2 text-[12.5px]">
            <span>Last 30 days:</span>
            <Badge tone={overview.due ? "amber" : "green"}>{overview.due} need an IRN</Badge>
            <Badge tone="green">{overview.done} with IRN</Badge>
            {overview.failed > 0 && <Badge tone="red">{overview.failed} failed</Badge>}
          </div>
          {settings.enabled && overview.due > 0 && <div><Button variant="secondary" onClick={bulk} disabled={pending}>Download bulk JSON of bills without IRN</Button></div>}
          {skipped.length > 0 && <ul className="text-[12px]">{skipped.map((x) => <li key={x.id} className="py-0.5"><span className="font-mono font-semibold">{x.docNo}</span> — {x.problems.join(" ")}</li>)}</ul>}
        </>}
      </Card>

      <div className="flex flex-col gap-3">
        <Card className="flex flex-col gap-3">
          <h2 className="font-bold">E-way bill</h2>
          <Checkbox label="We move goods worth more than the limit (e-way bill on the sale page)" checked={f.ewbEnabled} onChange={(e) => setF({ ...f, ewbEnabled: e.target.checked })} />
          {f.ewbEnabled && <>
            <Field label="Limit (₹, tax included)" hint="₹50,000 by law; some states use a different limit within the state." error={errors.ewbLimit}>
              <Input type="number" min={0} value={String(f.ewbLimit)} onChange={(e) => setF({ ...f, ewbLimit: Number(e.target.value) })} />
            </Field>
            <Field label="Usual transport">
              <Select value={f.ewbDefaultMode} onChange={(e) => setF({ ...f, ewbDefaultMode: e.target.value as EinvoiceSettings["ewbDefaultMode"] })}>
                <option value="1">Road</option><option value="2">Rail</option><option value="3">Air</option><option value="4">Ship</option>
              </Select>
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Usual transporter ID" hint="GSTIN or TRANSIN" error={errors.ewbTransporterId}><Input {...txt("ewbTransporterId")} /></Field>
              <Field label="Transporter name" error={errors.ewbTransporterName}><Input {...txt("ewbTransporterName")} /></Field>
            </div>
            <div className="text-[12.5px] text-ink-soft">Validity: one day per 200 km, to midnight. Cancel within 24 hours. With e-invoicing on, B2B e-way bills are made from the IRN. Last 30 days: {overview.ewb} e-way bills.</div>
          </>}
        </Card>
        <Card className="flex flex-col gap-2">
          <h2 className="font-bold">Shop addresses (seller on the e-invoice)</h2>
          <ul className="divide-y divide-line-soft text-[12.5px]">
            {locations.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-2 py-1">
                <span className="flex-1">{l.name}{l.state && <span className="text-ink-soft"> · {l.state}</span>}</span>
                {l.problems.length ? l.problems.map((p) => <Badge key={p} tone="red">{p}</Badge>) : <Badge tone="green">ready</Badge>}
              </li>
            ))}
          </ul>
          {locations.some((l) => l.problems.length) && <Alert tone="info">Fix these in Settings › Locations — the IRP rejects a seller without address, city, 6-digit PIN and the GSTIN&apos;s state.</Alert>}
        </Card>
        <div><Button onClick={save} disabled={pending}>Save</Button></div>
      </div>
    </div>
  );
}
