"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveRentalSettings } from "@/app/(app)/rentals/actions";
import { Button, Card, Checkbox, Field, Input, Select, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";

type Settings = { graceMinutes: number; earlyReturn: "full" | "requote"; idProofRequired: boolean; terms: string; insuranceTerms: string; cancellationFee: number; autoMonthlyBill: boolean; signatureAtHandover: boolean; idVerifiedRequired: boolean; agreementStyle: "classic" | "compact" };

/** Settings › Rental: fleet locations, grace minutes, early return, ID proof, agreement terms, cancellation fee. */
export function RentalSettingsForm({ settings, locations, sym }: { settings: Settings; locations: Array<{ id: number; name: string; fleet: boolean }>; sym: string }) {
  const router = useRouter();
  const [fleet, setFleet] = useState(new Set(locations.filter((l) => l.fleet).map((l) => l.id)));
  const [grace, setGrace] = useState(String(settings.graceMinutes));
  const [idProof, setIdProof] = useState(settings.idProofRequired);
  const [terms, setTerms] = useState(settings.terms);
  const [insTerms, setInsTerms] = useState(settings.insuranceTerms);
  const [early, setEarly] = useState(settings.earlyReturn);
  const [fee, setFee] = useState(settings.cancellationFee ? String(settings.cancellationFee) : "");
  const [monthly, setMonthly] = useState(settings.autoMonthlyBill);
  const [sign, setSign] = useState(settings.signatureAtHandover);
  const [idVerified, setIdVerified] = useState(settings.idVerifiedRequired);
  const [style, setStyle] = useState(settings.agreementStyle);
  const [pending, start] = useTransition();
  return (
    <form data-hotkey-form className="grid max-w-3xl gap-3" onSubmit={(e) => { e.preventDefault(); start(async () => {
      const r = await saveRentalSettings({ fleetLocationIds: [...fleet], graceMinutes: grace || 0, idProofRequired: idProof, earlyReturn: early, terms, insuranceTerms: insTerms, cancellationFee: fee || 0, autoMonthlyBill: monthly, signatureAtHandover: sign, idVerifiedRequired: idVerified, agreementStyle: style });
      if (r.ok) { toast("Rental settings saved"); router.refresh(); } else toast(r.error.message, "error");
    }); }}>
      <Card>
        <h2>Rental fleet</h2>
        <p className="mb-2 text-[12.5px] text-ink-soft">Units kept for rent live at a fleet location (one per shop that rents). Move them there with a stock transfer. Keep it apart from the counter&apos;s own location so the POS never sells a rental unit.</p>
        <ul className="flex flex-col gap-1">{locations.map((l) => (
          <li key={l.id}><Checkbox label={l.name} checked={fleet.has(l.id)} onChange={(e) => setFleet((s) => { const n = new Set(s); if (e.target.checked) n.add(l.id); else n.delete(l.id); return n; })} /></li>
        ))}</ul>
      </Card>
      <Card>
        <h2>Rules</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Grace minutes" hint="A return this late does not add a tier or a late fee"><Input inputMode="numeric" value={grace} onChange={(e) => setGrace(e.target.value)} /></Field>
          <Field label="Early return"><Select value={early} onChange={(e) => setEarly(e.target.value as Settings["earlyReturn"])}><option value="full">Charge the full booked period</option><option value="requote">Re-price to the actual time</option></Select></Field>
          <Field label={`Cancellation fee default (${sym})`}><Input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} placeholder="0" /></Field>
          <div className="flex items-end pb-2"><Checkbox label="ID proof required before hand over" checked={idProof} onChange={(e) => setIdProof(e.target.checked)} /></div>
          <div className="flex items-end pb-2"><Checkbox label="Customer must sign at hand over" checked={sign} onChange={(e) => setSign(e.target.checked)} /></div>
          <div className="sm:col-span-2"><Checkbox label="Confirm only when the customer's ID is verified" checked={idVerified} onChange={(e) => setIdVerified(e.target.checked)} />
            <p className="mt-0.5 text-[12px] text-ink-soft">The customer&apos;s ID (type and number, ticked as checked) is kept on their contact; staff update it from the rental with “Update ID”.</p></div>
          <div className="sm:col-span-2"><Checkbox label="Bill monthly rentals every month by themselves" checked={monthly} onChange={(e) => setMonthly(e.target.checked)} />
            <p className="mt-0.5 text-[12px] text-ink-soft">A rental priced on the monthly rate that is still out gets an interim bill for each month that has passed. The customer&apos;s advance pays it first.</p></div>
        </div>
      </Card>
      <Card>
        <h2>Agreement terms</h2>
        <Textarea rows={6} value={terms} onChange={(e) => setTerms(e.target.value)} />
        <p className="mt-1 text-[12px] text-ink-soft">Printed on the quote and the rental agreement.</p>
        <Field label="Agreement layout"><Select value={style} onChange={(e) => setStyle(e.target.value as Settings["agreementStyle"])}><option value="classic">Classic — roomy</option><option value="compact">Compact — fits one page</option></Select></Field>
      </Card>
      <Card>
        <h2>Insurance terms</h2>
        <Textarea rows={3} value={insTerms} onChange={(e) => setInsTerms(e.target.value)} placeholder="What the insurance covers, and what the customer still pays" />
        <p className="mt-1 text-[12px] text-ink-soft">Printed when an item on the rental has insurance.</p>
      </Card>
      <div><Button type="submit" disabled={pending} hotkey="Ctrl+S">{pending ? "Saving…" : "Save"}</Button></div>
    </form>
  );
}
