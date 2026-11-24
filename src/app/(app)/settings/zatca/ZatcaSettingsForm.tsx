"use client";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Alert, Badge, Button, Card, Checkbox, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import type { ZatcaSettings } from "@/lib/services/zatca";
import { saveZatcaSettingsAction, zatcaOnboardAction, zatcaRetryAction, zatcaSignMissingAction } from "./actions";

type Overview = {
  unit: { env: string; status: string; commonName: string; serialNumber: string; orgUnit: string; icv: number; certExpiresAt: string | null; lastError: string | null; updatedAt: string | null } | null;
  counts: Record<string, number>;
  recent: Array<{ document_id: number; doc_no: string | null; kind: string; doc_type: string; icv: number; status: string; errors: string[] | null; warnings: string[] | null; submitted_at: string | null }>;
  missing: number;
};

const TONE: Record<string, "green" | "amber" | "red" | "neutral"> = { reported: "green", cleared: "green", warning: "amber", pending: "neutral", rejected: "red", error: "red" };
const ENV_LABEL: Record<string, string> = { sandbox: "Developer sandbox (test)", simulation: "Simulation (Fatoora test portal)", production: "Production (live)" };

/**
 * Settings › ZATCA: the seller's address as ZATCA wants it, Phase 2 on/off, onboarding the EGS unit with the portal's
 * OTP, and what happened to the latest bills (reported / cleared / rejected, retry).
 */
export function ZatcaSettingsForm({ settings, problems, vatNumber, overview }: { settings: ZatcaSettings; problems: string[]; vatNumber: string; overview: Overview }) {
  const router = useRouter();
  const [f, setF] = useState(settings);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [egs, setEgs] = useState({ env: "simulation" as "sandbox" | "simulation" | "production", otp: "", commonName: "POS-1", serialNumber: "1-Quikpair|2-POS|3-0001", orgUnit: "Main branch", invoiceTypes: "1100" as "1100" | "1000" | "0100" });
  const [pending, start] = useTransition();
  const set = (k: keyof ZatcaSettings) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const u = overview.unit;

  const save = () => start(async () => {
    const r = await saveZatcaSettingsAction(f);
    if (!r.ok) { setErrors(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    setErrors({}); toast("ZATCA settings saved"); router.refresh();
  });
  const onboard = () => start(async () => {
    const r = await zatcaOnboardAction(egs);
    if (!r.ok) { setErrors(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    setErrors({}); setEgs({ ...egs, otp: "" }); toast("Onboarded — new bills are signed and sent to ZATCA"); router.refresh();
  });
  const retry = () => start(async () => { const r = await zatcaRetryAction({}); if (r.ok) toast(`${r.data.queued} bill(s) queued again`); router.refresh(); });
  const signMissing = () => start(async () => { const r = await zatcaSignMissingAction({}); if (r.ok) toast(`Signed ${r.data.signed} of ${r.data.of}`); else toast(r.error.message, "error"); router.refresh(); });

  return (
    <div className="grid items-start gap-3 lg:grid-cols-2">
      <Card className="flex flex-col gap-3">
        <h2 className="font-bold">Seller details on the invoice</h2>
        <div className="text-[12px] text-ink-soft">VAT number: <b>{vatNumber || "—"}</b> (Settings › Business). The address must be the national address: 4-digit building number, 5-digit postal code.</div>
        {problems.length > 0 && <Alert tone="info">Still needed: {problems.join(", ")}.</Alert>}
        <Field label="Commercial registration (CRN)" error={errors.crn}><Input value={f.crn} onChange={set("crn")} inputMode="numeric" maxLength={10} /></Field>
        <div className="grid grid-cols-3 gap-3">
          <div className="col-span-2"><Field label="Street" error={errors.street}><Input value={f.street} onChange={set("street")} /></Field></div>
          <Field label="Building no." error={errors.building}><Input value={f.building} onChange={set("building")} inputMode="numeric" maxLength={4} /></Field>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <Field label="District" error={errors.district}><Input value={f.district} onChange={set("district")} /></Field>
          <Field label="City" error={errors.city}><Input value={f.city} onChange={set("city")} /></Field>
          <Field label="Postal code" error={errors.postalZone}><Input value={f.postalZone} onChange={set("postalZone")} inputMode="numeric" maxLength={5} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Additional number (optional)"><Input value={f.additional} onChange={set("additional")} /></Field>
          <Field label="Industry"><Input value={f.industry} onChange={set("industry")} /></Field>
        </div>
        <Checkbox label="Phase 2 — sign every bill and send it to ZATCA (needs the device onboarded below)" checked={f.phase2} onChange={(e) => setF({ ...f, phase2: e.target.checked })} />
        <div><Button onClick={save} disabled={pending}>Save</Button></div>
      </Card>

      <Card className="flex flex-col gap-3">
        <h2 className="font-bold">This device (EGS unit)</h2>
        {u ? (
          <div className="text-[12.5px]">
            <div className="flex items-center gap-2"><Badge tone={u.status === "active" ? "green" : "red"}>{u.status}</Badge> {ENV_LABEL[u.env] ?? u.env}</div>
            <div className="mt-1">{u.commonName} · {u.serialNumber} · {u.orgUnit}</div>
            <div>Bills signed: {u.icv}{u.certExpiresAt ? ` · certificate valid until ${u.certExpiresAt.slice(0, 10)}` : ""}</div>
            {u.lastError && <Alert>{u.lastError}</Alert>}
          </div>
        ) : <div className="text-[12.5px] text-ink-soft">Not onboarded yet. In the Fatoora portal (fatoora.zatca.gov.sa) choose <i>Onboard new solution unit / device</i> to get a 6-digit OTP, then fill this in. Test with <b>Simulation</b> first.</div>}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Environment"><Select value={egs.env} onChange={(e) => setEgs({ ...egs, env: e.target.value as typeof egs.env })}>{Object.entries(ENV_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="OTP" error={errors.otp} hint={egs.env === "sandbox" ? "Sandbox: 123345" : "From the Fatoora portal, valid 1 hour"}><Input value={egs.otp} onChange={(e) => setEgs({ ...egs, otp: e.target.value })} inputMode="numeric" maxLength={6} /></Field>
          <Field label="Device name" error={errors.commonName}><Input value={egs.commonName} onChange={(e) => setEgs({ ...egs, commonName: e.target.value })} /></Field>
          <Field label="Branch" error={errors.orgUnit}><Input value={egs.orgUnit} onChange={(e) => setEgs({ ...egs, orgUnit: e.target.value })} /></Field>
          <Field label="Serial" error={errors.serialNumber} hint="1-solution|2-model|3-serial"><Input value={egs.serialNumber} onChange={(e) => setEgs({ ...egs, serialNumber: e.target.value })} /></Field>
          <Field label="Issues"><Select value={egs.invoiceTypes} onChange={(e) => setEgs({ ...egs, invoiceTypes: e.target.value as typeof egs.invoiceTypes })}><option value="1100">B2B and B2C (standard + simplified)</option><option value="0100">B2C only (simplified)</option><option value="1000">B2B only (standard)</option></Select></Field>
        </div>
        <div><Button onClick={onboard} disabled={pending || problems.length > 0}>{u ? "Onboard again" : "Onboard with ZATCA"}</Button></div>
        <div className="text-[11.5px] text-ink-soft">Onboarding makes a key on this server, asks ZATCA for a compliance certificate, sends ZATCA its test invoices, then gets the production certificate. Onboarding again starts a new device with a new chain.</div>
      </Card>

      <Card className="flex flex-col gap-2 lg:col-span-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto font-bold">Bills sent to ZATCA</h2>
          {Object.entries(overview.counts).map(([k, n]) => <Badge key={k} tone={TONE[k] ?? "neutral"}>{k}: {n}</Badge>)}
          {overview.missing > 0 && <Button variant="secondary" onClick={signMissing} disabled={pending}>Sign {overview.missing} missing</Button>}
          <Button variant="secondary" onClick={retry} disabled={pending}>Retry pending / rejected</Button>
        </div>
        <table className="w-full text-[12.5px]">
          <thead><tr className="text-left text-ink-soft"><th>Bill</th><th>Kind</th><th>ICV</th><th>Status</th><th>ZATCA says</th></tr></thead>
          <tbody>
            {overview.recent.map((r) => (
              <tr key={r.document_id} className="border-t border-line-soft align-top">
                <td><Link className="text-brand" href={`/sales/${r.document_id}`}>{r.doc_no ?? r.document_id}</Link></td>
                <td>{r.kind === "standard" ? "B2B (cleared)" : "B2C (reported)"} · {r.doc_type}</td>
                <td>{r.icv}</td>
                <td><Badge tone={TONE[r.status] ?? "neutral"}>{r.status}</Badge></td>
                <td className="max-w-[520px] text-[11.5px]">{[...(r.errors ?? []), ...(r.warnings ?? [])].join(" · ") || "—"}</td>
              </tr>
            ))}
            {!overview.recent.length && <tr><td colSpan={5} className="py-3 text-ink-soft">No signed bills yet.</td></tr>}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
