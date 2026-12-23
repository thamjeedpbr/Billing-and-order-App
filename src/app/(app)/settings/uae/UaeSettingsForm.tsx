"use client";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Alert, Badge, Button, Card, Checkbox, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { uaeEinvoicingDates, type UaeSettings } from "@/lib/uae/settings";
import { AE_ID_TYPES, authorityLabel } from "@/lib/uae/legal-id";
import { saveUaeSettingsAction } from "./actions";

const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** Settings › UAE VAT & e-invoicing: the business's band and flags, and whether every shop has its emirate. */
export function UaeSettingsForm({ settings, currency, trn, trnOk, locations }: { settings: UaeSettings; currency: string; trn: string; trnOk: boolean; locations: Array<{ id: number; name: string; state: string | null; emirate: string | null }> }) {
  const router = useRouter();
  const [f, setF] = useState(settings);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [pending, start] = useTransition();
  const dates = uaeEinvoicingDates(f.revenue);
  const save = () => start(async () => {
    const r = await saveUaeSettingsAction(f);
    setErrors(r.ok ? {} : r.error.fieldErrors ?? {});
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast("UAE settings saved"); router.refresh();
  });
  return (
    <div className="grid items-start gap-3 lg:grid-cols-2">
      <Card className="flex flex-col gap-3">
        <h2 className="font-bold">VAT</h2>
        <div className="text-[12.5px]">TRN: <b>{trn || "—"}</b> {trn && !trnOk && <Badge tone="red">not 15 digits starting 100</Badge>} <span className="text-ink-soft">(Settings › Business)</span></div>
        <div className="text-[12.5px]">VAT return: <Link className="text-brand" href="/reports/uae-vat-201">Reports › VAT 201</Link> — box 1 is split by each shop&apos;s emirate below.</div>
        <div className="text-[12.5px]">Reverse charge: buy imported goods or services under <i>VAT 5% reverse charge (imported goods / services)</i> (Settings › Taxes); they fill boxes 3, 6 and 10.</div>
        <Checkbox label="We are in a designated (free) zone" checked={f.freeZone} onChange={(e) => setF({ ...f, freeZone: e.target.checked })} />
        <Checkbox label="We sell under the profit margin scheme (used goods)" checked={f.marginScheme} onChange={(e) => setF({ ...f, marginScheme: e.target.checked })} />
        <h3 className="mt-1 font-semibold">Shops and their emirate</h3>
        <ul className="divide-y divide-line-soft text-[12.5px]">
          {locations.map((l) => <li key={l.id} className="flex items-center gap-2 py-1"><span className="flex-1">{l.name}</span>{l.emirate ? <Badge tone="green">{l.emirate}</Badge> : <Badge tone="red">{l.state ? `"${l.state}" is not an emirate` : "no emirate"}</Badge>}</li>)}
        </ul>
        {locations.some((l) => !l.emirate) && <Alert tone="info">Set the State of each location to its emirate (Settings › Locations) so its sales land in the right VAT 201 box.</Alert>}
      </Card>
      <Card className="flex flex-col gap-3">
        <h2 className="font-bold">E-invoicing (Ministerial Decision 244/2025)</h2>
        <Field label="Your business"><Select value={f.revenue} onChange={(e) => setF({ ...f, revenue: e.target.value as UaeSettings["revenue"] })}>
          <option value="50m+">Revenue AED 50 million or more</option><option value="below">Revenue below AED 50 million</option><option value="government">Government entity</option>
        </Select></Field>
        <div className="text-[12.5px]">Appoint a service provider (ASP) by <b>{day(dates.aspBy)}</b>; B2B and B2G e-invoices are mandatory from <b>{day(dates.liveFrom)}</b>. Sales to consumers (B2C) are not included.</div>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Your business ID"><Select value={f.legalIdType} onChange={(e) => setF({ ...f, legalIdType: e.target.value as UaeSettings["legalIdType"] })}>
            {Object.entries(AE_ID_TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </Select></Field>
          <Field label="Number" error={errors.legalId}><Input value={f.legalId} onChange={(e) => setF({ ...f, legalId: e.target.value })} /></Field>
          {authorityLabel(f.legalIdType) && <div className="col-span-2"><Field label={authorityLabel(f.legalIdType)!} hint={f.legalIdType === "PAS" ? "2 letters, e.g. IN" : "As printed on the licence, e.g. Dubai Economy and Tourism"} error={errors.legalIdAuthority}>
            <Input value={f.legalIdAuthority} onChange={(e) => setF({ ...f, legalIdAuthority: e.target.value })} /></Field></div>}
          {currency !== "AED" && <div className="col-span-2"><Field label={`1 ${currency} in AED`} hint="Every e-invoice also shows its amounts in AED" error={errors.aedRate}>
            <Input value={f.aedRate} onChange={(e) => setF({ ...f, aedRate: e.target.value })} inputMode="decimal" placeholder="3.6725" /></Field></div>}
        </div>
        <div className="text-[12.5px]">Your Accredited Service Provider is set up below. The app makes the PINT AE file of each B2B bill and sends it to them; they deliver it over Peppol and report it to the FTA.</div>
        <div><Button onClick={save} disabled={pending}>Save</Button></div>
      </Card>
    </div>
  );
}
