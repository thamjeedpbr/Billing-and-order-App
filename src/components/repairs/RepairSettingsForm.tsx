"use client";
import { useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { saveRepairSettingsAction } from "@/app/(app)/repairs/actions";
import { REPAIR_DEFAULTS, REPAIR_STATUS_LABEL, REPAIR_MESSAGE_EVENTS, REPAIR_MESSAGE_LABEL, REPAIR_MESSAGE_DEFAULTS, STICKER_SIZES, CARD_FORMATS, REF_LABEL_MAX, type RepairSettings } from "@/lib/services/repair-settings";
import { Alert, Button, Checkbox, Choice, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { ItemTypesEditor } from "./ItemTypesEditor";

/** One chip / question per line — simple to edit, reorder and paste. */
const lines = (v: string) => v.split("\n").map((x) => x.trim()).filter(Boolean);

export function RepairSettingsForm({ initial, sym, hasModels }: { /** the shop has models to pick from */ hasModels: boolean; initial: RepairSettings; sym: string }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const [v, setV] = useState({ ...initial, problems: initial.problems.join("\n"), accessories: initial.accessories.join("\n"), risks: initial.risks.join("\n"), conditions: initial.conditions.join("\n"), warrantyTerms: initial.warrantyTerms.join("\n"), missingItems: initial.missingItems.join("\n"), qcItems: initial.qc.items.join("\n") });
  const [ref, setRef] = useState({ on: !!initial.refLabel, name: initial.refLabel || REPAIR_DEFAULTS.refLabel }); // the name stays while the box is switched off
  const [err, setErr] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    start(async () => {
      const { qcItems, ...rest } = v;
      const r = await saveRepairSettingsAction({ ...rest, refLabel: ref.on ? ref.name : "", problems: lines(v.problems), accessories: lines(v.accessories), risks: lines(v.risks), conditions: lines(v.conditions), warrantyTerms: lines(v.warrantyTerms), missingItems: lines(v.missingItems), qc: { ...v.qc, items: lines(qcItems) } });
      if (!r.ok) { setErr(r.error.message); return; }
      toast("Repair settings saved"); router.refresh();
    });
  };
  const reset = () => setV({ ...REPAIR_DEFAULTS, problems: REPAIR_DEFAULTS.problems.join("\n"), accessories: REPAIR_DEFAULTS.accessories.join("\n"), risks: REPAIR_DEFAULTS.risks.join("\n"), conditions: REPAIR_DEFAULTS.conditions.join("\n"), warrantyTerms: REPAIR_DEFAULTS.warrantyTerms.join("\n"), missingItems: REPAIR_DEFAULTS.missingItems.join("\n"), qcItems: REPAIR_DEFAULTS.qc.items.join("\n") });
  return (
    <form onSubmit={submit} data-hotkey-form className="contents">
      <EditorLayout backHref="/repairs" title="Repair settings" subtitle="What New job offers, warranty and approval rules, job card terms" hints={[["Ctrl+S", "Save"], ["Esc", "Back"]]}
        side={<>
          <SideSection title="Rules">
            <Field label="Repair warranty (days)" hint="Picked at Deliver — staff can change it there"><Input type="number" min="0" value={v.warrantyDays} onChange={(e) => setV({ ...v, warrantyDays: Number(e.target.value) })} /></Field>
            <Field label="Ask approval when the bill is above the estimate by (%)"><Input type="number" min="0" step="any" value={v.overrunPct} onChange={(e) => setV({ ...v, overrunPct: Number(e.target.value) })} /></Field>
            <Field label={`Inspection charge (${sym})`} hint="Offered when a job is cancelled or returned unrepaired"><Input type="number" min="0" step="any" value={v.inspectionCharge} onChange={(e) => setV({ ...v, inspectionCharge: Number(e.target.value) })} /></Field>
          </SideSection>
          <SideSection title="Warranty jobs" hint="A job that came back while the repair warranty runs">
            <Field label="Labour"><Select value={v.warrantyLabour} onChange={(e) => setV({ ...v, warrantyLabour: e.target.value as RepairSettings["warrantyLabour"] })}><option value="free">Free (0)</option><option value="normal">Normal price</option></Select></Field>
            <Field label="Parts"><Select value={v.warrantyParts} onChange={(e) => setV({ ...v, warrantyParts: e.target.value as RepairSettings["warrantyParts"] })}><option value="cost">At cost</option><option value="free">Free (0)</option><option value="normal">Normal price</option></Select></Field>
          </SideSection>
          <SideSection title="Product warranty claims" hint="An item we sold, still under its product warranty">
            <Field label="Labour"><Select value={v.productWarrantyLabour} onChange={(e) => setV({ ...v, productWarrantyLabour: e.target.value as RepairSettings["productWarrantyLabour"] })}><option value="free">Free (0)</option><option value="normal">Normal price</option></Select></Field>
            <Field label="Parts"><Select value={v.productWarrantyParts} onChange={(e) => setV({ ...v, productWarrantyParts: e.target.value as RepairSettings["productWarrantyParts"] })}><option value="cost">At cost</option><option value="free">Free (0)</option><option value="normal">Normal price</option></Select></Field>
          </SideSection>
          <SideSection title="Delivery receipt">
            <Checkbox label="Show parts (with serials) on the receipt" checked={v.receiptShowParts} onChange={(e) => setV({ ...v, receiptShowParts: e.target.checked })} />
            <Field label="Warranty ending reminder — days before" hint="Sent only when switched on in Settings › Messaging, to customers who chose WhatsApp updates"><Input type="number" min="1" max="90" value={v.warrantyNudgeDays} onChange={(e) => setV({ ...v, warrantyNudgeDays: Number(e.target.value) })} /></Field>
          </SideSection>
          <SideSection title="Priority" hint="Promised time from intake, in hours (0 = staff pick it)">
            <div className="grid grid-cols-3 gap-2">
              <Field label="Normal"><Input type="number" min="0" value={v.priority.normalHours} onChange={(e) => setV({ ...v, priority: { ...v.priority, normalHours: Number(e.target.value) } })} /></Field>
              <Field label="Urgent"><Input type="number" min="0" value={v.priority.urgentHours} onChange={(e) => setV({ ...v, priority: { ...v.priority, urgentHours: Number(e.target.value) } })} /></Field>
              <Field label="Express"><Input type="number" min="0" value={v.priority.expressHours} onChange={(e) => setV({ ...v, priority: { ...v.priority, expressHours: Number(e.target.value) } })} /></Field>
            </div>
            <Field label={`Express charge (${sym})`} hint="Shown at intake as a reminder to add it"><Input type="number" min="0" step="any" value={v.priority.expressCharge} onChange={(e) => setV({ ...v, priority: { ...v.priority, expressCharge: Number(e.target.value) } })} /></Field>
          </SideSection>
          <SideSection title="QC check before Ready">
            <Checkbox label="Use a QC checklist" checked={v.qc.on} onChange={(e) => setV({ ...v, qc: { ...v.qc, on: e.target.checked } })} />
            {v.qc.on && <>
              <Checkbox label="Must pass before the job can be Ready" checked={v.qc.required} onChange={(e) => setV({ ...v, qc: { ...v.qc, required: e.target.checked } })} />
              <Checkbox label="Someone else must sign it off" checked={v.qc.secondUser} onChange={(e) => setV({ ...v, qc: { ...v.qc, secondUser: e.target.checked } })} />
              <Field label="Checks (one per line)"><Textarea rows={6} value={v.qcItems} onChange={(e) => setV({ ...v, qcItems: e.target.value })} /></Field>
            </>}
          </SideSection>
          <SideSection title="Signature">
            <Checkbox label="Customer must sign at delivery" checked={v.signatureAtDelivery} onChange={(e) => setV({ ...v, signatureAtDelivery: e.target.checked })} />
          </SideSection>
          <SideSection title="Job card">
            <Field label="Paper" hint="The other sizes stay one tap away on the print page"><Select value={v.cardFormat} onChange={(e) => setV({ ...v, cardFormat: e.target.value as RepairSettings["cardFormat"] })}>{CARD_FORMATS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
            <LinkButton href="/settings/repair/layouts" variant="secondary">Arrange your own job card</LinkButton>
          </SideSection>
          <SideSection title="Item sticker">
            <Field label="Label size (mm)"><Select value={v.stickerSize} onChange={(e) => setV({ ...v, stickerSize: e.target.value })}>{STICKER_SIZES.map((z) => <option key={z} value={z}>{z.replace("x", " × ")}</option>)}</Select></Field>
            <LinkButton href="/settings/repair/layouts" variant="secondary">Arrange your own sticker</LinkButton>
          </SideSection>
          <SideSection title="Defaults"><Button type="button" variant="ghost" onClick={reset}>Put back the default lists</Button></SideSection>
        </>}
        footer={<div className="flex flex-col gap-2">
          {err && <Alert>{err}</Alert>}
          <div className="grid grid-cols-5 gap-2"><LinkButton href="/repairs" variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Back</LinkButton><Button type="submit" disabled={pending} hotkey="Ctrl+S" className="col-span-3">{pending ? "Saving…" : "Save"}</Button></div>
        </div>}>
        <ItemTypesEditor types={v.itemTypes} onChange={(itemTypes) => setV({ ...v, itemTypes })} />
        <section className="gbox mb-3 flex flex-col gap-2">
          <h2 className="text-[15px] font-semibold">Brand and model on a job</h2>
          <div className="grid gap-2 sm:grid-cols-2">
            <Choice tall on={v.brandModel === "free"} onClick={() => setV({ ...v, brandModel: "free" })}>Type freely<span className="text-[12px] font-normal text-ink-soft">A new name joins the list for next time</span></Choice>
            <Choice tall on={v.brandModel === "list"} disabled={!hasModels && v.brandModel !== "list"} onClick={() => setV({ ...v, brandModel: "list" })}>Pick from the list only<span className="text-[12px] font-normal text-ink-soft">{hasModels ? "No spelling differences between jobs" : "Add brands and models first"}</span></Choice>
          </div>
          <div><LinkButton href="/repairs/prices" variant="secondary">{hasModels ? "Open brands and models" : "Add brands and models"}</LinkButton></div>
          <p className="text-[12.5px] text-ink-soft">The list is under <Link href="/repairs/prices" className="text-accent hover:underline">Repairs › Repair prices</Link>, one for all branches. Who may add to it: the permission “Add brands and models”.</p>
        </section>
        <section className="gbox mb-3 flex flex-col gap-2">
          <h2 className="text-[15px] font-semibold">Another company&apos;s job number</h2>
          <p className="text-[12.5px] text-ink-soft">For a service centre that repairs for a brand: a box beside the item&apos;s number on each job. It prints on the job card, and you can search by it.</p>
          <Checkbox label="Use this box on jobs" checked={ref.on} onChange={(e) => setRef({ ...ref, on: e.target.checked })} />
          {ref.on && <div className="sm:max-w-[320px]"><Field label="What the box is called"><Input value={ref.name} required maxLength={REF_LABEL_MAX} placeholder="Samsung job card ref." onChange={(e) => setRef({ ...ref, name: e.target.value })} /></Field></div>}
        </section>
        <p className="mb-2 text-[12.5px] text-ink-soft">The main lists below are for phones and any kind of item without its own list.</p>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Problem chips (one per line)"><Textarea rows={9} value={v.problems} onChange={(e) => setV({ ...v, problems: e.target.value })} /></Field>
          <Field label="Accessory chips (one per line)"><Textarea rows={9} value={v.accessories} onChange={(e) => setV({ ...v, accessories: e.target.value })} /></Field>
          <Field label="Not handed in — chips (one per line)" hint="What the customer kept; printed on the job card"><Textarea rows={5} value={v.missingItems} onChange={(e) => setV({ ...v, missingItems: e.target.value })} /></Field>
          <Field label="Risks the customer accepts (one per line)"><Textarea rows={5} value={v.risks} onChange={(e) => setV({ ...v, risks: e.target.value })} /></Field>
          <Field label="Condition questions — yes / no (one per line)"><Textarea rows={5} value={v.conditions} onChange={(e) => setV({ ...v, conditions: e.target.value })} /></Field>
          <Field label="Job card terms"><Textarea rows={5} value={v.cardTerms} onChange={(e) => setV({ ...v, cardTerms: e.target.value })} /></Field>
          <Field label="After-repair terms" hint="Printed on the delivery receipt, the job card and the warranty card"><Textarea rows={5} value={v.afterTerms} onChange={(e) => setV({ ...v, afterTerms: e.target.value })} /></Field>
          <Field label="Warranty terms to pick at Deliver (one per line)"><Textarea rows={5} value={v.warrantyTerms} onChange={(e) => setV({ ...v, warrantyTerms: e.target.value })} /></Field>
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
            Words in braces are filled in: {"{customer} {job_no} {device} {status} {total} {due} {estimate} {promised} {track_link} {shop} {shop_phone} {warranty_until} {warranty_note}"}.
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
