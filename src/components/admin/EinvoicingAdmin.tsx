"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Checkbox, Field, Input, Select, Textarea } from "@/components/ui";
import { ConnectGuide } from "@/components/einv/ConnectGuide";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { Box, Empty, Sub } from "@/components/admin/ui";
import { fmtDateTime } from "@/lib/format";
import { EINV_ADAPTER_LABEL, EINV_ADAPTERS, EINV_ADAPTERS_READY, EINV_SUPPORT, EINV_SUPPORT_LABEL, type EinvAdapter } from "@/lib/uae/providers";
import { adminSaveEinvAccount, adminSaveEinvProvider, adminSyncEinvCatalogue, adminTestEinvAccount, type adminEinvOverview } from "@/lib/services/uae-einv-admin";
import { accountPill, supportPill } from "./EinvoicingTab";

/** Super admin › E-invoicing (UAE): our provider accounts and the provider list — docs/37 §12, mock-up super-admin-einvoicing.html. */
type O = Awaited<ReturnType<typeof adminEinvOverview>>;
type Account = O["accounts"][number];
type Provider = O["providers"][number];

// ───────────────────────────── our accounts ─────────────────────────────

export function EinvAccounts({ accounts, providers, timeZone }: { accounts: Account[]; providers: Provider[]; timeZone: string }) {
  const router = useRouter();
  const [edit, setEdit] = useState<Account | "new" | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const test = async (id: number) => {
    setBusy(id);
    const r = await adminTestEinvAccount({ id });
    setBusy(null);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast(r.data.message, r.data.ok ? "success" : "error"); router.refresh();
  };
  return (
    <>
      <Box title={<>Our provider accounts <span className="ml-auto"><Button className="!h-8" onClick={() => setEdit("new")}>+ Add account</Button></span></>}>
        <p className="px-3.5 pt-2.5 text-[12.5px] text-ink-soft">Our own partner / reseller contracts. Companies on &ldquo;Quikpair&apos;s provider&rdquo; send through one of these.</p>
        {accounts.length === 0 ? <Empty>No account yet. Add one — the practice provider works without a contract, for trying the flow.</Empty> : (
          <div className="overflow-x-auto">
            <table className="dt">
              <thead><tr><th>Account</th><th>Provider</th><th>Mode</th><th>Connection</th><th className="num">Companies</th><th>Allowance</th><th /></tr></thead>
              <tbody>{accounts.map((a) => (
                <tr key={a.id}>
                  <td><b>{a.label}</b>{a.partnerRef && <Sub>Partner ID {a.partnerRef}</Sub>}</td>
                  <td>{a.provider} {supportPill(a.support)}</td>
                  <td>{a.env === "live" ? "Live" : "Test"}</td>
                  <td>{accountPill(a.status)}{a.lastOkAt && <Sub>worked {fmtDateTime(a.lastOkAt, timeZone)}</Sub>}{a.lastError && <Sub red>{a.lastError}</Sub>}
                    {a.problems.length > 0 && <Sub red>{a.problems.join(" · ")}</Sub>}</td>
                  <td className="num">{a.companies}</td>
                  <td>{a.allowanceMonth ? `${a.allowanceMonth.toLocaleString("en")} / month · warn at ${a.warnPct} %` : <span className="text-ink-soft">pay per message</span>}</td>
                  <td className="whitespace-nowrap text-right">
                    <Button variant="secondary" className="!h-8" disabled={busy === a.id} onClick={() => test(a.id)}>{busy === a.id ? "Testing…" : "Test"}</Button>{" "}
                    <Button variant="secondary" className="!h-8" onClick={() => setEdit(a)}>Edit</Button>
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Box>
      {edit && <AccountModal a={edit === "new" ? null : edit} providers={providers} onClose={() => setEdit(null)} />}
    </>
  );
}

function AccountModal({ a, providers, onClose }: { a: Account | null; providers: Provider[]; onClose: () => void }) {
  const router = useRouter();
  const usable = providers.filter((p) => p.enabled && p.support !== "not_supported");
  const [providerId, setProviderId] = useState(String(a?.providerId ?? usable.find((p) => p.adapter === "sandbox")?.id ?? usable[0]?.id ?? ""));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string[]>>({});
  const p = providers.find((x) => String(x.id) === providerId);
  const same = a && String(a.providerId) === providerId;
  const save = async (fd: FormData) => {
    setBusy(true); setErr({});
    const n = (k: string) => { const v = String(fd.get(k) ?? "").trim(); return v ? Number(v) : null; };
    const r = await adminSaveEinvAccount({
      id: a?.id ?? null, providerId: Number(providerId), env: fd.get("env") === "live" ? "live" : "test", label: String(fd.get("label") ?? ""),
      partnerRef: String(fd.get("partnerRef") ?? "") || null, allowanceMonth: n("allowanceMonth"), warnPct: n("warnPct") ?? 80,
      username: String(fd.get("username") ?? ""), apiKeyHeader: "", participantId: String(fd.get("participantId") ?? ""), secret: String(fd.get("secret") ?? ""), off: fd.get("off") === "on",
    });
    setBusy(false);
    if (!r.ok) { setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    toast("Account saved"); onClose(); router.refresh();
  };
  return (
    <Modal title={a ? `${a.label} — edit` : "Add one of our provider accounts"} onClose={onClose} width="w-[600px]">
      <form onSubmit={(e) => { e.preventDefault(); void save(new FormData(e.currentTarget)); }} className="flex flex-col gap-3 p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Provider" required error={err.providerId}>
            <Select value={providerId} onChange={(e) => setProviderId(e.target.value)}>
              {usable.map((x) => <option key={x.id} value={x.id}>{x.name}{x.mofNo ? ` (#${x.mofNo})` : ""} — {EINV_SUPPORT_LABEL[x.support as keyof typeof EINV_SUPPORT_LABEL] ?? x.support}</option>)}
            </Select>
          </Field>
          <Field label="Name" required error={err.label}><Input name="label" defaultValue={a?.label ?? (p ? `${p.name} — test` : "")} placeholder="A-Cube — live" /></Field>
          <Field label="Mode"><Select name="env" defaultValue={a?.env ?? "test"}><option value="test">Test</option><option value="live">Live</option></Select></Field>
          <Field label="Partner ID (optional)"><Input name="partnerRef" defaultValue={a?.partnerRef ?? ""} /></Field>
          {p?.fields.map((f) => f.key === "secret"
            ? <Field key={f.key} label={f.label} required={!(same && a?.hasSecret)} error={err.secret} hint={same && a?.hasSecret ? "Saved — leave blank to keep it" : "Saved sealed, never shown again"}><Input name="secret" type="password" autoComplete="new-password" /></Field>
            : f.key === "username" ? <Field key={f.key} label={f.label}><Input name="username" defaultValue={same ? a?.settings.username : ""} /></Field>
            : f.key === "participantId" ? <Field key={f.key} label="Participant / partner ID at the provider (optional)"><Input name="participantId" defaultValue={same ? a?.settings.participantId : ""} /></Field> : null)}
          <Field label="Messages included / month" hint="Blank = pay per message"><Input name="allowanceMonth" inputMode="numeric" defaultValue={a?.allowanceMonth ?? ""} /></Field>
          <Field label="Warn at (%)"><Input name="warnPct" inputMode="numeric" defaultValue={a?.warnPct ?? 80} /></Field>
        </div>
        <ConnectGuide adapter={p?.adapter} forMany />
        {p && p.adapter === "sandbox" && <Alert tone="info">The practice provider needs no keys: nothing leaves the app, every correct bill is marked delivered.</Alert>}
        {p && !EINV_ADAPTERS_READY.includes(p.adapter as EinvAdapter) && <Alert>The {EINV_ADAPTER_LABEL[p.adapter as EinvAdapter]} is not built yet — bills can&apos;t go through this account until it is.</Alert>}
        {p && p.adapter === "generic" && p.support !== "setup" && p.support !== "built_in" && <Alert>{p.name} has no connection set up yet (Provider list › Edit) — set it up before bills can go.</Alert>}
        {a && <Checkbox name="off" label="Switch this account off (no company can send through it)" defaultChecked={a.status === "off"} />}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button></div>
      </form>
    </Modal>
  );
}

// ───────────────────────────── provider list ─────────────────────────────

const FILTERS = [["all", "All"], ...EINV_SUPPORT.map((k) => [k, EINV_SUPPORT_LABEL[k]] as const)] as const;

export function EinvProviders({ providers }: { providers: Provider[] }) {
  const router = useRouter();
  const [show, setShow] = useState<string>("all");
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState<Provider | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const shown = providers.filter((p) => (show === "all" || p.support === show) && (!q || p.name.toLowerCase().includes(q.toLowerCase()) || String(p.mofNo ?? "") === q));
  const sync = async () => {
    setBusy(true);
    const r = await adminSyncEinvCatalogue({});
    setBusy(false);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast(r.data.added ? `${r.data.added} new provider${r.data.added > 1 ? "s" : ""} added` : "The list is up to date"); router.refresh();
  };
  return (
    <>
      <Box title={<>Provider list <span className="ml-auto flex gap-1.5"><Button variant="secondary" className="!h-8" disabled={busy} onClick={sync}>Update from Ministry list</Button><Button className="!h-8" onClick={() => setEdit("new")}>+ Add provider</Button></span></>}>
        <div className="flex flex-wrap items-center gap-1.5 px-3.5 pt-2.5">
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or MoF #" className="!h-8 !w-[220px]" />
          {FILTERS.map(([k, label]) => (
            <button key={k} type="button" onClick={() => setShow(k)} className={`h-8 rounded-full border px-3 text-[12.5px] ${show === k ? "border-accent bg-accent text-white" : "border-line bg-white"}`}>
              {label} {k === "all" ? providers.length : providers.filter((p) => p.support === k).length}
            </button>
          ))}
        </div>
        <div className="overflow-x-auto">
          <table className="dt">
            <thead><tr><th className="num">MoF #</th><th>Provider</th><th>Support</th><th>Connection</th><th className="num">Companies</th><th>Notes</th><th /></tr></thead>
            <tbody>{shown.map((p) => (
              <tr key={p.id} className={p.enabled ? "" : "opacity-60"}>
                <td className="num">{p.mofNo ?? "—"}</td>
                <td><b>{p.name}</b>{p.kind && <Sub>{p.kind}</Sub>}</td>
                <td>{supportPill(p.support)}</td>
                <td className="text-[12.5px]">{EINV_ADAPTER_LABEL[p.adapter as EinvAdapter] ?? p.adapter}{p.adapter === "generic" && p.genericConfig?.baseUrl ? <Sub>{String(p.genericConfig.baseUrl)}</Sub> : null}</td>
                <td className="num">{p.companies}</td>
                <td className="max-w-[360px] text-[12.5px] text-ink-soft">{p.notes}</td>
                <td><Button variant="secondary" className="!h-8" onClick={() => setEdit(p)}>Edit</Button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <p className="px-3.5 py-2.5 text-[12.5px] text-ink-soft">Companies see this list (names and support level) when they choose their own provider, so they know before they pick one in EmaraTax.</p>
      </Box>
      {edit && <ProviderModal p={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
    </>
  );
}

const g = (p: Provider | null, k: string, d = "") => String((p?.genericConfig as Record<string, unknown> | null)?.[k] ?? d);

function ProviderModal({ p, onClose }: { p: Provider | null; onClose: () => void }) {
  const router = useRouter();
  const [adapter, setAdapter] = useState(p?.adapter ?? "generic");
  const [auth, setAuth] = useState(g(p, "authType", "api_key"));
  const [body, setBody] = useState(g(p, "body", "xml"));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string[]>>({});
  const save = async (fd: FormData) => {
    setBusy(true); setErr({});
    const v = (k: string) => String(fd.get(k) ?? "");
    const r = await adminSaveEinvProvider({
      id: p?.id ?? null, name: v("name"), mofNo: v("mofNo") ? Number(v("mofNo")) : null, support: v("support") as typeof EINV_SUPPORT[number], adapter: adapter as EinvAdapter,
      kind: v("kind") || null, notes: v("notes") || null, docsUrl: v("docsUrl") || null, enabled: fd.get("enabled") === "on",
      generic: adapter === "generic" ? {
        baseUrl: v("baseUrl"), testBaseUrl: v("testBaseUrl"), sendPath: v("sendPath"), statusPath: v("statusPath"), authType: auth as "api_key", apiKeyHeader: v("apiKeyHeader"),
        tokenUrl: v("tokenUrl"), scope: v("scope"), body: body as "xml", jsonField: v("jsonField"), extraHeaders: v("extraHeaders"),
        idPath: v("idPath"), statusField: v("statusField"), errorsPath: v("errorsPath"), deliveredWords: v("deliveredWords"), rejectedWords: v("rejectedWords"),
      } : null,
    });
    setBusy(false);
    if (!r.ok) { setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    toast("Provider saved"); onClose(); router.refresh();
  };
  const e = (k: string) => err[`generic.${k}`];
  return (
    <Modal title={p ? `${p.name} — connection set-up` : "Add a provider"} onClose={onClose} width="w-[760px]">
      <form onSubmit={(ev) => { ev.preventDefault(); void save(new FormData(ev.currentTarget)); }} className="flex flex-col gap-3 p-4">
        <p className="text-[12.5px] text-ink-soft">No code needed: this form says how the provider&apos;s API takes bills. Saved once here, every company on it only enters its own keys.</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Name" required error={err.name}><Input name="name" defaultValue={p?.name ?? ""} /></Field>
          <Field label="MoF #" error={err.mofNo}><Input name="mofNo" inputMode="numeric" defaultValue={p?.mofNo ?? ""} /></Field>
          <Field label="Support">
            <Select name="support" defaultValue={p?.support ?? "unchecked"}>{EINV_SUPPORT.map((k) => <option key={k} value={k}>{EINV_SUPPORT_LABEL[k]}</option>)}</Select>
          </Field>
          <Field label="Connection type">
            <Select value={adapter} onChange={(ev) => setAdapter(ev.target.value as EinvAdapter)}>
              {EINV_ADAPTERS.map((k) => <option key={k} value={k}>{EINV_ADAPTER_LABEL[k]}{EINV_ADAPTERS_READY.includes(k) ? "" : " — not built yet"}</option>)}
            </Select>
          </Field>
          <Field label="Kind"><Input name="kind" defaultValue={p?.kind ?? ""} placeholder="API platform" /></Field>
          <Field label="API documentation" error={err.docsUrl}><Input name="docsUrl" defaultValue={p?.docsUrl ?? ""} placeholder="https://…" /></Field>
        </div>
        {adapter === "generic" && <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Test address" error={e("testBaseUrl")}><Input name="testBaseUrl" defaultValue={g(p, "testBaseUrl")} placeholder="https://sandbox.provider.ae/v1" /></Field>
            <Field label="Live address" error={e("baseUrl")}><Input name="baseUrl" defaultValue={g(p, "baseUrl")} placeholder="https://api.provider.ae/v1" /></Field>
            <Field label="Sign-in">
              <Select value={auth} onChange={(ev) => setAuth(ev.target.value)}>
                <option value="api_key">API key in a header</option><option value="bearer">Bearer token</option><option value="basic">User name + password</option><option value="oauth2">OAuth client credentials</option>
              </Select>
            </Field>
            {auth === "api_key" && <Field label="Key header" error={e("apiKeyHeader")}><Input name="apiKeyHeader" defaultValue={g(p, "apiKeyHeader", "X-API-Key")} /></Field>}
            {auth === "oauth2" && <>
              <Field label="Token URL" error={e("tokenUrl")}><Input name="tokenUrl" defaultValue={g(p, "tokenUrl")} /></Field>
              <Field label="Scope"><Input name="scope" defaultValue={g(p, "scope")} /></Field>
            </>}
            <Field label="Send path"><Input name="sendPath" defaultValue={g(p, "sendPath", "/invoices")} /></Field>
            <Field label="What is sent">
              <Select value={body} onChange={(ev) => setBody(ev.target.value)}>
                <option value="xml">Our PINT AE XML as it is</option><option value="json_base64">XML as base64 in a JSON field</option><option value="json_xml">XML as text in a JSON field</option>
              </Select>
            </Field>
            {body !== "xml" && <Field label="JSON field" error={e("jsonField")}><Input name="jsonField" defaultValue={g(p, "jsonField", "document")} /></Field>}
            <Field label="Status path" hint="{id} = the provider's id of the bill; blank = none"><Input name="statusPath" defaultValue={g(p, "statusPath", "/invoices/{id}")} /></Field>
            <Field label="Id field in the answer"><Input name="idPath" defaultValue={g(p, "idPath", "id")} /></Field>
            <Field label="Status field"><Input name="statusField" defaultValue={g(p, "statusField", "status")} /></Field>
            <Field label="Errors field"><Input name="errorsPath" defaultValue={g(p, "errorsPath", "errors")} /></Field>
            <Field label="Words meaning delivered"><Input name="deliveredWords" defaultValue={g(p, "deliveredWords")} placeholder="delivered, accepted, reported" /></Field>
            <Field label="Words meaning refused"><Input name="rejectedWords" defaultValue={g(p, "rejectedWords")} placeholder="rejected, failed, invalid" /></Field>
          </div>
          <Field label="Extra headers (one “Name: value” per line, never keys)" error={e("extraHeaders")}><Textarea name="extraHeaders" rows={2} defaultValue={g(p, "extraHeaders")} /></Field>
        </>}
        <Field label="Notes"><Textarea name="notes" rows={2} defaultValue={p?.notes ?? ""} /></Field>
        <Checkbox name="enabled" label="Shown to companies and offered for accounts" defaultChecked={p?.enabled ?? true} />
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button></div>
      </form>
    </Modal>
  );
}
