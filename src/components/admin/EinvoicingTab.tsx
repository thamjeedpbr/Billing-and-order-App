"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Alert, Button, Checkbox, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { ConnectGuide } from "@/components/einv/ConnectGuide";
import { Box, Pill } from "@/components/admin/ui";
import { EinvChargesPanel } from "@/components/admin/EinvChargesPanel";
import { fmtDateTime } from "@/lib/format";
import { EINV_SUPPORT_LABEL, type EinvMode, type EinvSupport } from "@/lib/uae/providers";
import { adminAssignEinv, adminTestEinvForBusiness, type adminEinvBusinessView } from "@/lib/services/uae-einv-admin";

/**
 * Super admin › Businesses › (business) › E-invoicing (UAE) — docs/37 §12, mock-up docs/mockups/super-admin-einvoicing.html.
 * Built like "Where the data lives": Quikpair's provider / Its own provider / Not yet. UAE businesses only.
 */
type View = Awaited<ReturnType<typeof adminEinvBusinessView>>;

export const EINV_MODE_CARDS: Array<[EinvMode, string, string]> = [
  ["quikpair", "Quikpair's provider", "Sent through one of our provider accounts. We set it up; the company only sees its bills and the monitor."],
  ["own", "Its own provider", "The company has its own contract with an accredited provider. Its keys are entered here by us, or by the company."],
  ["off", "Not yet", "No e-invoicing for now (sells only to consumers, or goes live later). Can be set any time."],
];

export function EinvModeCards({ mode, onPick }: { mode: EinvMode; onPick: (m: EinvMode) => void }) {
  return (
    <div className="grid gap-2.5 md:grid-cols-3">
      {EINV_MODE_CARDS.map(([k, title, body]) => (
        <button key={k} type="button" onClick={() => onPick(k)} aria-pressed={mode === k}
          className={`rounded-[10px] p-3 text-left ${mode === k ? "border-2 border-brand bg-brand-soft p-[11px]" : "border border-line bg-white hover:border-accent"}`}>
          <b className="block text-[14px]">{title}</b><span className="text-[12.5px] text-ink-soft">{body}</span>
        </button>
      ))}
    </div>
  );
}

export const supportPill = (s: string) => {
  const label = EINV_SUPPORT_LABEL[s as EinvSupport] ?? s;
  return <Pill tone={s === "built_in" ? "blue" : s === "setup" || s === "test" ? "soft" : s === "not_supported" ? "redsoft" : "grey"}>{label}</Pill>;
};
export const accountPill = (status: string) =>
  status === "connected" ? <Pill tone="blue">Working</Pill> : status === "failing" ? <Pill tone="redsoft">Sign-in failing</Pill> : status === "off" ? <Pill tone="grey">Switched off</Pill> : <Pill tone="grey">Not tried yet</Pill>;

export function EinvoicingTab({ v, timeZone }: { v: View; timeZone: string }) {
  const router = useRouter();
  const a = v.assignment;
  const ownNow = v.ownAccounts.find((x) => x.id === a?.accountId) ?? v.ownAccounts[0] ?? null;
  const [mode, setMode] = useState<EinvMode>((a?.mode as EinvMode | undefined) ?? "off");
  const [accountId, setAccountId] = useState<string>(String(a?.mode === "quikpair" && a.accountId ? a.accountId : v.ourAccounts[0]?.id ?? ""));
  const [providerId, setProviderId] = useState<string>(String(ownNow?.providerId ?? ""));
  const [keysBy, setKeysBy] = useState<"admin" | "company">((a?.keysBy as "admin" | "company" | undefined) ?? "admin");
  const [billing, setBilling] = useState(a?.billing ?? "included");
  const [billsPer, setBillsPer] = useState<"month" | "year">((a?.billsPer as "month" | "year" | undefined) ?? "month");
  const [overLimit, setOverLimit] = useState<"charge" | "hold">((a?.overLimit as "charge" | "hold" | undefined) ?? "charge");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string[]>>({});
  const provider = v.providers.find((p) => String(p.id) === providerId) ?? null;
  const sameProvider = ownNow && String(ownNow.providerId) === providerId;

  const save = async (fd: FormData) => {
    setBusy(true); setErr({});
    const r = await adminAssignEinv({
      businessId: v.business.id, mode,
      accountId: mode === "quikpair" ? Number(accountId) || null : null,
      own: mode === "own" ? { providerId: Number(providerId), env: fd.get("env") === "test" ? "test" : "live", username: String(fd.get("username") ?? ""),
        apiKeyHeader: "", participantId: String(fd.get("ownParticipant") ?? ""), secret: String(fd.get("secret") ?? "") } : null,
      keysBy, lockedByAdmin: fd.get("locked") === "on", billing: billing as "included" | "per_bill" | "none", pricePerBill: String(fd.get("pricePerBill") ?? "").trim() || null,
      billsIncluded: String(fd.get("billsIncluded") ?? "").trim() ? Number(fd.get("billsIncluded")) : null, billsPer, overLimit,
      warnPct: Number(fd.get("warnPct") ?? 80) || 80,
      revenueGroup: (fd.get("revenueGroup") || null) as "large" | "small" | "government" | null,
      providerCompanyRef: String(fd.get("providerCompanyRef") ?? "") || null, participantId: String(fd.get("participantId") ?? "") || null,
      registration: fd.get("registration") as "none" | "pending_emaratax" | "registered", autoSend: fd.get("autoSend") === "on", receive: fd.get("receive") === "on",
    });
    setBusy(false);
    if (!r.ok) { setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    toast(mode === "off" ? "Saved — no e-invoicing for now" : "Saved — bills go through this provider from now on"); router.refresh();
  };
  const test = async () => {
    setBusy(true);
    const r = await adminTestEinvForBusiness({ businessId: v.business.id });
    setBusy(false);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast(r.data.message, r.data.ok ? "success" : "error"); router.refresh();
  };

  const cur = v.current;
  return (
    <>
    <form onSubmit={(e) => { e.preventDefault(); void save(new FormData(e.currentTarget)); }} className="flex flex-col gap-3.5">
      <Box title={<>Where e-invoices go {cur ? accountPill(cur.status) : null}</>} pad>
        <EinvModeCards mode={mode} onPick={setMode} />
        {cur && a?.mode !== "off" && (
          <p className="mt-2.5 text-[12.5px] text-ink-soft">
            Now: <b className="text-ink">{cur.provider}</b> · {cur.label} · {cur.env === "live" ? "Live" : "Test"}
            {cur.lastOkAt && <> · last worked {fmtDateTime(cur.lastOkAt, timeZone)}</>}
          </p>
        )}
        {cur?.lastError && <div className="mt-2"><Alert>{cur.lastError}</Alert></div>}
        {cur && cur.problems.length > 0 && <div className="mt-2"><Alert>Can&apos;t send yet: {cur.problems.join(" · ")}</Alert></div>}

        {mode === "quikpair" && (
          <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <Field label="Our account" required error={err.accountId}>
              <Select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                {v.ourAccounts.length === 0 && <option value="">No account yet — add one in Super admin › E-invoicing</option>}
                {v.ourAccounts.map((x) => <option key={x.id} value={x.id}>{x.label} — {x.provider} ({x.env === "live" ? "live" : "test"})</option>)}
              </Select>
            </Field>
            <Field label="Company at the provider" hint="Its sub-account / legal-entity ID there, if the provider gave one"><Input name="providerCompanyRef" defaultValue={a?.providerCompanyRef ?? ""} /></Field>
          </div>
        )}

        {mode === "own" && (
          <div className="mt-3 flex flex-col gap-3">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              <Field label="Provider (from the Ministry's list)" required error={err["own.providerId"]}>
                <Select value={providerId} onChange={(e) => setProviderId(e.target.value)}>
                  <option value="">Choose…</option>
                  {v.providers.map((p) => <option key={p.id} value={p.id} disabled={p.support === "not_supported"}>{p.name}{p.mofNo ? ` (#${p.mofNo})` : ""} — {EINV_SUPPORT_LABEL[p.support as EinvSupport] ?? p.support}</option>)}
                </Select>
              </Field>
              <Field label="Who enters the keys">
                <Select value={keysBy} onChange={(e) => setKeysBy(e.target.value as "admin" | "company")}>
                  <option value="admin">Us, here</option><option value="company">The company, in its Settings</option>
                </Select>
              </Field>
              <Field label="Mode"><Select name="env" defaultValue={ownNow?.env ?? "live"}><option value="live">Live</option><option value="test">Test</option></Select></Field>
            </div>
            {provider && provider.support === "unchecked" && <p className="text-[12.5px] text-ink-soft">Not checked yet: set up its connection in Super admin › E-invoicing › Provider list before bills can go.</p>}
            {provider && keysBy === "admin" && provider.fields.length > 0 && (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {provider.fields.map((f) => f.key === "secret"
                  ? <Field key={f.key} label={f.label} required={!(sameProvider && ownNow?.hasSecret)} error={err["own.secret"]} hint={sameProvider && ownNow?.hasSecret ? "Saved — leave blank to keep it" : "Saved sealed, never shown again"}>
                      <Input name="secret" type="password" autoComplete="new-password" /></Field>
                  : f.key === "username" ? <Field key={f.key} label={f.label}><Input name="username" defaultValue={sameProvider ? ownNow?.settings.username : ""} /></Field>
                  : f.key === "participantId" ? <Field key={f.key} label={f.label}><Input name="ownParticipant" defaultValue={sameProvider ? ownNow?.settings.participantId : ""} /></Field> : null)}
              </div>
            )}
            {provider && <ConnectGuide adapter={provider.adapter} />}
            {keysBy === "company" && <p className="text-[12.5px] text-ink-soft">The company enters its keys in Settings › UAE VAT &amp; e-invoicing (unless locked below).</p>}
          </div>
        )}
      </Box>

      {mode !== "off" && (
        <Box title="Company details" pad>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Field label="TRN / TIN"><Input value={v.business.trn ?? "— set the TRN in the company's Settings"} readOnly /></Field>
            <Field label="Peppol ID" error={err.participantId} hint="0235: and the first 10 digits of the TRN"><Input name="participantId" defaultValue={a?.participantId ?? v.business.participantId ?? ""} placeholder="0235:1002233445" /></Field>
            <Field label="Registration">
              <Select name="registration" defaultValue={a?.registration ?? "none"}>
                <option value="none">Not yet</option><option value="pending_emaratax">Waiting: company to choose the provider in EmaraTax</option><option value="registered">Registered</option>
              </Select>
            </Field>
            <Field label="Revenue group">
              <Select name="revenueGroup" defaultValue={a?.revenueGroup ?? ""}>
                <option value="">—</option><option value="small">Below AED 50M — live 1 Jul 2027</option><option value="large">AED 50M or more — live 1 Jan 2027</option><option value="government">Government — live 1 Oct 2027</option>
              </Select>
            </Field>
          </div>
          <div className="mt-3 flex flex-col gap-1.5">
            <Checkbox name="locked" label={mode === "quikpair" ? "Lock — the company can't change the provider (it sees “Provided by Quikpair”)" : "Lock — the company can't change its provider or keys"} defaultChecked={a?.lockedByAdmin ?? mode === "quikpair"} />
            <Checkbox name="autoSend" label="Send automatically when a bill is saved" defaultChecked={a?.autoSend ?? true} />
            <Checkbox name="receive" label="Receive supplier bills (when the provider supports it)" defaultChecked={a?.receive ?? false} />
          </div>
          <p className="mt-3 border-t border-dashed border-line pt-2 text-[12.5px] text-ink-soft">
            Switching provider keeps all history: bills already sent stay with the old provider. The company must also choose the provider in EmaraTax (E-INVOICING) — remind them.
          </p>
        </Box>
      )}

      {mode === "quikpair" && (
        <Box title="Charges for e-invoices" pad>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <Field label="Charges">
              <Select value={billing} onChange={(e) => setBilling(e.target.value)}>
                <option value="included">Bills included, extras charged</option><option value="per_bill">Charge every bill</option><option value="none">Not charged</option>
              </Select>
            </Field>
            {billing === "included" && <Field label="Bills included" error={err.billsIncluded} hint="Blank = none included"><Input name="billsIncluded" inputMode="numeric" defaultValue={a?.billsIncluded ?? ""} placeholder="100" /></Field>}
            {billing !== "none" && <>
              <Field label="Per"><Select value={billsPer} onChange={(e) => setBillsPer(e.target.value as "month" | "year")}><option value="month">Month</option><option value="year">Year</option></Select></Field>
              <Field label={billing === "per_bill" ? "Price per bill (AED)" : "Price per extra bill (AED)"} error={err.pricePerBill} hint="Blank = free"><Input name="pricePerBill" inputMode="decimal" defaultValue={a?.pricePerBill ?? ""} placeholder="0.50" /></Field>
              <Field label="Warn the company at (%)" error={err.warnPct}><Input name="warnPct" inputMode="numeric" defaultValue={a?.warnPct ?? 80} /></Field>
            </>}
          </div>
          {billing !== "none" && (
            <fieldset className="mt-3 flex flex-col gap-1.5 text-[13px]">
              <legend className="mb-1 text-[12.5px] text-ink-soft">When the {billing === "per_bill" ? "bills added" : "included bills"} are used up</legend>
              <label className="flex items-start gap-2"><input type="radio" name="overLimit" checked={overLimit === "charge"} onChange={() => setOverLimit("charge")} className="mt-0.5" />
                <span><b>Keep sending, charge each extra bill</b> — on the period&apos;s statement</span></label>
              <label className="flex items-start gap-2"><input type="radio" name="overLimit" checked={overLimit === "hold"} onChange={() => setOverLimit("hold")} className="mt-0.5" />
                <span><b>Stop sending until bills are added</b> — new bills wait and the company is told to ask for more. <span className="text-ink-soft">UAE law needs bills to businesses sent on time — use with care.</span></span></label>
            </fieldset>
          )}
          <p className="mt-2 text-[12.5px] text-ink-soft">Counts only bills the provider took (refused ones are free). The law gives each company 100 free e-invoices a year at the provider — this is what Quikpair charges for its service.</p>
        </Box>
      )}
      {mode === "own" && <p className="text-[12.5px] text-ink-soft">The company pays its own provider directly — Quikpair charges nothing for e-invoices.</p>}

      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
        {a?.accountId && a.mode !== "off" && <Button type="button" variant="secondary" disabled={busy} onClick={test}>Test connection</Button>}
        <Link href="/admin/einvoicing" className="ml-auto text-[13px] text-accent hover:underline">All UAE companies ›</Link>
      </div>
    </form>
    {v.charges && a?.mode === "quikpair" && <EinvChargesPanel businessId={v.business.id} charges={v.charges} timeZone={timeZone} />}
    </>
  );
}
