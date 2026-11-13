"use client";
import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { saveRepairSettingsAction } from "@/app/(app)/repairs/actions";
import { REPAIR_DEFAULTS, REPAIR_STATUS_LABEL, REPAIR_MESSAGE_EVENTS, REPAIR_MESSAGE_LABEL, REPAIR_MESSAGE_DEFAULTS, STICKER_SIZES, type RepairSettings } from "@/lib/services/repair-settings";
import { Alert, Button, Checkbox, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";

/** One chip / question per line — simple to edit, reorder and paste. */
const lines = (v: string) => v.split("\n").map((x) => x.trim()).filter(Boolean);

export function RepairSettingsForm({ initial, sym }: { initial: RepairSettings; sym: string }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const [v, setV] = useState({ ...initial, problems: initial.problems.join("\n"), accessories: initial.accessories.join("\n"), risks: initial.risks.join("\n"), conditions: initial.conditions.join("\n") });
  const [err, setErr] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    start(async () => {
      const r = await saveRepairSettingsAction({ ...v, problems: lines(v.problems), accessories: lines(v.accessories), risks: lines(v.risks), conditions: lines(v.conditions) });
      if (!r.ok) { setErr(r.error.message); return; }
      toast("Repair settings saved"); router.refresh();
    });
  };
  const reset = () => setV({ ...REPAIR_DEFAULTS, problems: REPAIR_DEFAULTS.problems.join("\n"), accessories: REPAIR_DEFAULTS.accessories.join("\n"), risks: REPAIR_DEFAULTS.risks.join("\n"), conditions: REPAIR_DEFAULTS.conditions.join("\n") });
  return (
    <form onSubmit={submit} data-hotkey-form className="contents">
      <EditorLayout backHref="/repairs" title="Repair settings" subtitle="What New job offers, warranty and approval rules, job card terms" hints={[["Ctrl+S", "Save"], ["Esc", "Back"]]}
        side={<>
          <SideSection title="Rules">
            <Field label="Repair warranty (days)" hint="Set on each job when it is delivered"><Input type="number" min="0" value={v.warrantyDays} onChange={(e) => setV({ ...v, warrantyDays: Number(e.target.value) })} /></Field>
            <Field label="Ask approval when the bill is above the estimate by (%)"><Input type="number" min="0" step="any" value={v.overrunPct} onChange={(e) => setV({ ...v, overrunPct: Number(e.target.value) })} /></Field>
            <Field label={`Inspection charge (${sym})`} hint="Offered when a job is cancelled or returned unrepaired"><Input type="number" min="0" step="any" value={v.inspectionCharge} onChange={(e) => setV({ ...v, inspectionCharge: Number(e.target.value) })} /></Field>
          </SideSection>
          <SideSection title="Warranty jobs" hint="A job that came back while the repair warranty runs">
            <Field label="Labour"><Select value={v.warrantyLabour} onChange={(e) => setV({ ...v, warrantyLabour: e.target.value as RepairSettings["warrantyLabour"] })}><option value="free">Free (0)</option><option value="normal">Normal price</option></Select></Field>
            <Field label="Parts"><Select value={v.warrantyParts} onChange={(e) => setV({ ...v, warrantyParts: e.target.value as RepairSettings["warrantyParts"] })}><option value="cost">At cost</option><option value="free">Free (0)</option><option value="normal">Normal price</option></Select></Field>
          </SideSection>
          <SideSection title="Signature">
            <Checkbox label="Customer must sign at delivery" checked={v.signatureAtDelivery} onChange={(e) => setV({ ...v, signatureAtDelivery: e.target.checked })} />
          </SideSection>
          <SideSection title="Device sticker">
            <Field label="Label size (mm)"><Select value={v.stickerSize} onChange={(e) => setV({ ...v, stickerSize: e.target.value })}>{STICKER_SIZES.map((z) => <option key={z} value={z}>{z.replace("x", " × ")}</option>)}</Select></Field>
          </SideSection>
          <SideSection title="Defaults"><Button type="button" variant="ghost" onClick={reset}>Put back the default lists</Button></SideSection>
        </>}
        footer={<div className="flex flex-col gap-2">
          {err && <Alert>{err}</Alert>}
          <div className="grid grid-cols-5 gap-2"><LinkButton href="/repairs" variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Back</LinkButton><Button type="submit" disabled={pending} hotkey="Ctrl+S" className="col-span-3">{pending ? "Saving…" : "Save"}</Button></div>
        </div>}>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Problem chips (one per line)"><Textarea rows={9} value={v.problems} onChange={(e) => setV({ ...v, problems: e.target.value })} /></Field>
          <Field label="Accessory chips (one per line)"><Textarea rows={9} value={v.accessories} onChange={(e) => setV({ ...v, accessories: e.target.value })} /></Field>
          <Field label="Risks the customer accepts (one per line)"><Textarea rows={5} value={v.risks} onChange={(e) => setV({ ...v, risks: e.target.value })} /></Field>
          <Field label="Condition questions — yes / no (one per line)"><Textarea rows={5} value={v.conditions} onChange={(e) => setV({ ...v, conditions: e.target.value })} /></Field>
          <Field label="Job card terms"><Textarea rows={5} value={v.cardTerms} onChange={(e) => setV({ ...v, cardTerms: e.target.value })} /></Field>
          <Field label="After-repair terms"><Textarea rows={5} value={v.afterTerms} onChange={(e) => setV({ ...v, afterTerms: e.target.value })} /></Field>
        </div>
        <section className="gbox mt-3 flex flex-col gap-2">
          <h2 className="text-[15px] font-semibold">Status names</h2>
          <p className="text-[12.5px] text-ink-soft">Your own word for each step — shown on every screen, the board and the customer&apos;s tracking page. Leave blank for the standard name.</p>
          <div className="grid gap-2 sm:grid-cols-3">
            {Object.entries(REPAIR_STATUS_LABEL).map(([k, l]) => (
              <Field key={k} label={l}><Input value={v.statusLabels[k] ?? ""} placeholder={l} maxLength={40} onChange={(e) => setV({ ...v, statusLabels: { ...v.statusLabels, [k]: e.target.value } })} /></Field>
            ))}
          </div>
        </section>
        <section className="gbox mt-3 flex flex-col gap-2">
          <h2 className="text-[15px] font-semibold">WhatsApp messages</h2>
          <p className="text-[12.5px] text-ink-soft">
            Words in braces are filled in: {"{customer} {job_no} {device} {status} {total} {due} {estimate} {promised} {track_link} {shop} {shop_phone}"}.
            Short sentences that appear only when there is a value: {"{promised_line} {due_line} {warranty_line}"}.
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            {REPAIR_MESSAGE_EVENTS.map((e) => (
              <Field key={e} label={REPAIR_MESSAGE_LABEL[e]}>
                <Textarea rows={4} value={v.messages[e]} onChange={(x) => setV({ ...v, messages: { ...v.messages, [e]: x.target.value } })} />
                {v.messages[e] !== REPAIR_MESSAGE_DEFAULTS[e] && <button type="button" className="self-start text-[12px] text-accent hover:underline" onClick={() => setV({ ...v, messages: { ...v.messages, [e]: REPAIR_MESSAGE_DEFAULTS[e] } })}>Put back the standard text</button>}
              </Field>
            ))}
          </div>
        </section>
      </EditorLayout>
    </form>
  );
}
