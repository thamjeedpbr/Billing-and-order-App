"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Badge, Button, Card, Checkbox, Field, Input, Select, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { ASP_LIST_DATE, ASP_PROVIDERS } from "@/lib/uae/asp-providers";
import { ASP_PRESETS, aspConfigProblems, type AspConfig } from "@/lib/uae/asp";
import { saveAspSettingsAction, testAspAction } from "./actions";

const OTHER = "__other";
const SECRET_LABEL: Record<AspConfig["authType"], string> = { api_key: "API key", bearer: "Access token", basic: "Password", oauth2: "Client secret" };

/**
 * Settings › UAE › Your ASP: pick the Accredited Service Provider from the Ministry's list and tell the app how its API
 * takes invoices (from the ASP's developer documentation). One connector, set up per business — lib/uae/asp.ts.
 */
export function AspSettingsForm({ config, counts }: { config: AspConfig & { hasSecret: boolean }; counts: Record<string, number> }) {
  const router = useRouter();
  const { hasSecret, ...initial } = config;
  const [f, setF] = useState({ ...initial, secret: "" });
  const [other, setOther] = useState(!!initial.provider && !(ASP_PROVIDERS as readonly string[]).includes(initial.provider));
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [pending, start] = useTransition();
  const txt = (k: "baseUrl" | "sendPath" | "statusPath" | "apiKeyHeader" | "username" | "tokenUrl" | "scope" | "jsonField" | "idPath" | "statusField" | "errorsPath" | "deliveredWords" | "rejectedWords") =>
    ({ value: f[k], onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });
  const missing = aspConfigProblems(f, hasSecret || !!f.secret);
  const save = () => start(async () => {
    const r = await saveAspSettingsAction(f);
    if (!r.ok) { setErrors(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    setErrors({}); setF({ ...f, secret: "" }); toast("ASP settings saved"); router.refresh();
  });
  const runTest = () => start(async () => {
    const r = await testAspAction({});
    if (!r.ok) { toast(r.error.message, "error"); return; }
    setTest(r.data);
  });
  const choose = (v: string) => {
    if (v === OTHER) { setOther(true); setF({ ...f, provider: "" }); return; }
    setOther(false); setF({ ...f, ...(ASP_PRESETS[v] ?? {}), provider: v });
  };

  return (
    <Card className="mt-3 flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-bold">Your ASP (Accredited Service Provider)</h2>
        {f.enabled && !missing.length ? <Badge tone="green">sending on</Badge> : <Badge>not sending</Badge>}
        <span className="ml-auto flex flex-wrap gap-1 text-[12px]">
          {Object.entries(counts).map(([k, n]) => <Badge key={k} tone={k === "delivered" ? "green" : k === "rejected" || k === "error" || k === "fix" ? "red" : k === "not sent" ? "neutral" : "amber"}>{n} {k === "fix" ? "needs fixing" : k}</Badge>)}
          {Object.keys(counts).length > 0 && <span className="text-ink-soft">B2B bills, last 90 days</span>}
        </span>
      </div>
      <p className="text-[12.5px] text-ink-soft">The FTA takes no invoices from businesses directly. Sign up with any ASP on the Ministry of Finance&apos;s list, ask them for their API documentation and keys, and fill them in here. Every ASP takes the same PINT AE file; only the way you send it differs.</p>

      <div className="grid gap-3 lg:grid-cols-2">
        <Field label={`ASP (Ministry of Finance list, ${ASP_LIST_DATE})`} error={errors.provider}>
          <Select value={other ? OTHER : f.provider} onChange={(e) => choose(e.target.value)}>
            <option value="">— choose —</option>
            {ASP_PROVIDERS.map((p) => <option key={p} value={p}>{p}{ASP_PRESETS[p] ? " ✓" : ""}</option>)}
            <option value={OTHER}>Other (not on this list)</option>
          </Select>
        </Field>
        {other && <Field label="ASP name" error={errors.provider}><Input value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })} /></Field>}
        <Field label="Environment"><Select value={f.env} onChange={(e) => setF({ ...f, env: e.target.value as AspConfig["env"] })}><option value="sandbox">Sandbox / test</option><option value="production">Production (live)</option></Select></Field>
      </div>

      <h3 className="font-semibold">Where to send</h3>
      <div className="grid gap-3 lg:grid-cols-3">
        <Field label="API address" required error={errors.baseUrl} hint="From the ASP's documentation"><Input {...txt("baseUrl")} placeholder="https://api.your-asp.ae/v1" /></Field>
        <Field label="Send path" error={errors.sendPath} hint="POST, e.g. /invoices"><Input {...txt("sendPath")} /></Field>
        <Field label="Status path" error={errors.statusPath} hint="GET; {id} = the ASP's id. Blank if none"><Input {...txt("statusPath")} /></Field>
      </div>

      <h3 className="font-semibold">Sign-in</h3>
      <div className="grid gap-3 lg:grid-cols-3">
        <Field label="Method"><Select value={f.authType} onChange={(e) => setF({ ...f, authType: e.target.value as AspConfig["authType"] })}>
          <option value="api_key">API key in a header</option><option value="bearer">Bearer token</option><option value="basic">User name + password</option><option value="oauth2">OAuth 2 (client ID + secret)</option>
        </Select></Field>
        {f.authType === "api_key" && <Field label="Header name" error={errors.apiKeyHeader}><Input {...txt("apiKeyHeader")} /></Field>}
        {(f.authType === "basic" || f.authType === "oauth2") && <Field label={f.authType === "basic" ? "User name" : "Client ID"} error={errors.username}><Input {...txt("username")} autoComplete="off" /></Field>}
        <Field label={SECRET_LABEL[f.authType]} error={errors.secret} hint={hasSecret ? "Saved — leave blank to keep" : "Stored encrypted"}><Input type="password" value={f.secret} onChange={(e) => setF({ ...f, secret: e.target.value })} autoComplete="new-password" /></Field>
        {f.authType === "oauth2" && <Field label="Token URL" error={errors.tokenUrl}><Input {...txt("tokenUrl")} placeholder="https://…/oauth/token" /></Field>}
        {f.authType === "oauth2" && <Field label="Scope" hint="If the ASP asks for one"><Input {...txt("scope")} /></Field>}
      </div>

      <details className="rounded border border-line-soft p-2 text-[12.5px]" open={f.body !== "xml" || !!f.extraHeaders}>
        <summary className="cursor-pointer font-semibold">How the invoice is sent and how the ASP answers</summary>
        <div className="mt-2 grid gap-3 lg:grid-cols-3">
          <Field label="Body"><Select value={f.body} onChange={(e) => setF({ ...f, body: e.target.value as AspConfig["body"] })}>
            <option value="xml">The XML itself (application/xml)</option><option value="json_base64">JSON with the XML in base64</option><option value="json_xml">JSON with the XML as text</option>
          </Select></Field>
          {f.body !== "xml" && <Field label="JSON field" error={errors.jsonField} hint="e.g. document, or invoice.content"><Input {...txt("jsonField")} /></Field>}
          <Field label="Extra headers" error={errors.extraHeaders} hint="One Name: value per line; no secrets">
            <Textarea className="min-h-[60px] font-mono text-[12px]" value={f.extraHeaders} onChange={(e) => setF({ ...f, extraHeaders: e.target.value })} />
          </Field>
          <Field label="Id in the answer" hint="dot path, e.g. id or data.documentId"><Input {...txt("idPath")} /></Field>
          <Field label="Status in the answer" hint="e.g. status or data.state"><Input {...txt("statusField")} /></Field>
          <Field label="Errors in the answer" hint="e.g. errors or validation.messages"><Input {...txt("errorsPath")} /></Field>
          <Field label="Words for delivered" hint="comma list"><Input {...txt("deliveredWords")} /></Field>
          <Field label="Words for rejected" hint="comma list"><Input {...txt("rejectedWords")} /></Field>
        </div>
      </details>

      <div className="flex flex-col gap-1">
        <Checkbox label="Send UAE B2B bills and credit notes to this ASP" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />
        <Checkbox label="Send each one by itself, at the time set under “When bills are sent” (otherwise use “Send to ASP” on the sale page)" checked={f.auto} onChange={(e) => setF({ ...f, auto: e.target.checked })} />
      </div>
      {f.enabled && missing.length > 0 && <Alert tone="info">Still needed: {missing.join(", ")}.</Alert>}
      {test && <Alert tone={test.ok ? "success" : "error"}>{test.message}</Alert>}
      <div className="flex gap-2">
        <Button onClick={save} disabled={pending}>Save</Button>
        <Button variant="secondary" onClick={runTest} disabled={pending} title="Uses the saved settings">Test connection</Button>
      </div>
    </Card>
  );
}
