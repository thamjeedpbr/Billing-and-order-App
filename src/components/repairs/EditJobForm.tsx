"use client";
import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { updateJobAction } from "@/app/(app)/repairs/actions";
import type { CustomerOption } from "@/lib/services/sale-options";
import { chipsFor, type RepairSettings } from "@/lib/services/repair-settings";
import { Alert, Button, Checkbox, Choice, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { CustomerPicker } from "@/components/sales/CustomerPicker";
import { toast } from "@/components/ui/toast";
import { PatternLock } from "./IntakeBits";
import { ItemFields, ItemTypePicker } from "./ItemFields";
import { useCatalog } from "./BrandModelFields";
import { SuggestTags } from "./SuggestFields";
import type { BrandCatalog } from "@/lib/services/repair";

type LockType = "none" | "pin" | "password" | "pattern";
export type EditJob = {
  id: number; jobNo: string; contactId: number; isInternal: boolean; imei: string; imei2: string; brand: string; model: string; colour: string; refNo: string;
  problems: string[]; description: string; accessoriesIn: string[]; risks: string[]; condition: Record<string, boolean | null>;
  lockType: LockType; hasLock: boolean; estimate: string; promisedAt: string; technicianId: number | null; notes: string; advanceTaken: boolean;
  waUpdates: boolean; intakeWarranty: boolean; intakeWarrantyNote: string; intakeWarrantyUntil: string;
  /** docs/30 §2 */ deviceType: string; itemDetails: Record<string, string>; missingItems: string[]; priority: "normal" | "urgent" | "express";
};
const LOCKS = [["none", "None"], ["pin", "PIN"], ["password", "Password"], ["pattern", "Pattern"]] as const;
const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

/**
 * Edit job (EditorLayout): the same blocks as New job for one device. The saved lock is never sent to the browser —
 * leave the secret blank to keep it. The customer can change only before any advance was taken.
 */
export function EditJobForm({ job, customers: initialCustomers, users, settings, sym, canAssign, catalog: initialCatalog }: {
  job: EditJob; customers: CustomerOption[]; users: Array<{ id: number; name: string }>; settings: RepairSettings; sym: string; canAssign: boolean; catalog: BrandCatalog;
}) {
  const router = useRouter(); const [pending, start] = useTransition();
  const [customers, setCustomers] = useState(initialCustomers);
  const [d, setD] = useState({ ...job, contactId: String(job.contactId), technicianId: String(job.technicianId ?? ""), lockSecret: "" });
  const catalog = useCatalog(initialCatalog);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<typeof d>) => setD((x) => ({ ...x, ...patch }));
  const back = `/repairs/${job.id}`;
  const L = chipsFor(settings, d.deviceType);
  const types = settings.itemTypes.filter((t) => t.on || t.key === d.deviceType);

  const submit = (e: FormEvent) => {
    e.preventDefault(); setError(null);
    start(async () => {
      const r = await updateJobAction({
        jobId: job.id, imei: d.imei, imei2: d.imei2, brand: d.brand, model: d.model, colour: d.colour, refNo: d.refNo, problems: d.problems, description: d.description,
        accessoriesIn: d.accessoriesIn, risks: d.risks, condition: d.condition, estimate: d.estimate, promisedAt: d.promisedAt, notes: d.notes,
        lockType: d.lockType, lockSecret: d.lockType === "none" ? null : d.lockSecret, keepLock: true,
        deviceType: d.deviceType, itemDetails: d.itemDetails, missingItems: d.missingItems, priority: d.priority,
        waUpdates: d.waUpdates, intakeWarranty: d.intakeWarranty, intakeWarrantyNote: d.intakeWarrantyNote, intakeWarrantyUntil: d.intakeWarrantyUntil,
        ...(Number(d.contactId) !== job.contactId ? { contactId: Number(d.contactId) } : {}),
        ...(canAssign ? { technicianId: d.technicianId || null } : {}),
      });
      if (!r.ok) { setError(r.error.message); return; }
      toast("Job saved"); router.push(back); router.refresh();
    });
  };

  return (
    <form onSubmit={submit} data-hotkey-form className="contents">
      <EditorLayout backHref={back} title={`Edit ${job.jobNo}`} subtitle="Item, problem, estimate and promised time" hints={[["Ctrl+S", "Save"], ["Esc", "Back"]]}
        side={<>
          {!job.isInternal && (
            <SideSection title="Customer" hint={job.advanceTaken ? "An advance was taken — the customer stays" : undefined}>
              {job.advanceTaken ? <p className="text-[14px] font-semibold">{customers.find((c) => c.id === job.contactId)?.name ?? "—"}</p>
                : <CustomerPicker searchKind="repair" customers={customers} value={d.contactId} onChange={(id) => set({ contactId: id })} onAdded={(c) => setCustomers((cs) => [c, ...cs])} sym={sym} />}
            </SideSection>
          )}
          <SideSection title="When and who">
            <Field label="Promised date and time"><Input type="datetime-local" value={d.promisedAt} onChange={(e) => set({ promisedAt: e.target.value })} /></Field>
            <Field label="Technician">
              <Select value={d.technicianId} onChange={(e) => set({ technicianId: e.target.value })} disabled={!canAssign}>
                <option value="">— nobody yet —</option>
                {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </Select>
            </Field>
            {!job.isInternal && <Checkbox label="Send updates on WhatsApp" checked={d.waUpdates} onChange={(e) => set({ waUpdates: e.target.checked })} />}
            <Field label={`Estimate (${sym})`} hint="A bill above it by more than the setting asks the customer again"><Input type="number" step="any" min="0" value={d.estimate} onChange={(e) => set({ estimate: e.target.value })} /></Field>
          </SideSection>
        </>}
        footer={<div className="flex flex-col gap-2">
          {error && <Alert>{error}</Alert>}
          <div className="grid grid-cols-5 gap-2">
            <LinkButton href={back} variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Back</LinkButton>
            <Button type="submit" disabled={pending} hotkey="Ctrl+S" className="col-span-3">{pending ? "Saving…" : "Save"}</Button>
          </div>
        </div>}>
        <section className="gbox flex flex-col gap-3">
          <ItemTypePicker types={types} value={d.deviceType} onChange={(deviceType) => set({ deviceType })} />
          <ItemFields type={L.type} v={d} set={set} catalog={catalog} refLabel={settings.refLabel} />
          <SuggestTags label="What's wrong" options={[...new Set([...L.problems, ...job.problems])]} value={d.problems} onChange={(v) => set({ problems: v })} />
          <Field label="Description"><Textarea rows={2} value={d.description} onChange={(e) => set({ description: e.target.value })} /></Field>
          <Field label="Comment (staff only)"><Textarea rows={2} value={d.notes} onChange={(e) => set({ notes: e.target.value })} maxLength={2000} placeholder="Not shown to the customer" /></Field>
          <Chips label="Handed in with" options={[...new Set([...L.accessories, ...d.accessoriesIn])]} value={d.accessoriesIn} onToggle={(v) => set({ accessoriesIn: toggle(d.accessoriesIn, v) })} />
          <Chips label="Not handed in" options={[...new Set([...L.missing, ...d.missingItems])]} value={d.missingItems} onToggle={(v) => set({ missingItems: toggle(d.missingItems, v) })} />
          <Chips label="Priority" options={["Normal", "Urgent", "Express"]} value={[d.priority[0]!.toUpperCase() + d.priority.slice(1)]} onToggle={(v) => set({ priority: v.toLowerCase() as typeof d.priority })} />
          <Chips label="Customer accepts" options={[...new Set([...L.risks, ...d.risks])]} value={d.risks} onToggle={(v) => set({ risks: toggle(d.risks, v) })} />
          {L.conditions.length + Object.keys(d.condition).length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-[13.5px] font-medium text-ink-soft">Condition</span>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {[...new Set([...L.conditions, ...Object.keys(d.condition)])].map((q) => (
                  <div key={q} className="flex items-center gap-2 text-[14px]">
                    <span className="min-w-0 flex-1">{q}</span>
                    {([[true, "Yes"], [false, "No"]] as const).map(([v, l]) => <Choice key={l} on={d.condition[q] === v} onClick={() => set({ condition: { ...d.condition, [q]: d.condition[q] === v ? null : v } })} className="w-14">{l}</Choice>)}
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {(L.type.lock || job.hasLock) && <Field label="Screen lock"><div className="flex gap-1">{LOCKS.map(([v, l]) => <Choice key={v} on={d.lockType === v} onClick={() => set({ lockType: v })} className="flex-1">{l}</Choice>)}</div></Field>}
            {d.lockType === "pattern" && <div className="flex flex-col gap-1"><span className="text-[13.5px] font-medium text-ink-soft">{job.hasLock ? "Pattern — leave empty to keep the saved one" : "Pattern — saved encrypted, never printed"}</span><PatternLock value={d.lockSecret} onChange={(v) => set({ lockSecret: v })} /></div>}
            {d.lockType !== "none" && d.lockType !== "pattern" && <Field label={d.lockType === "pin" ? "PIN" : "Password"} hint={job.hasLock ? "Leave blank to keep the saved one" : "Saved encrypted — never printed"}>
              <Input value={d.lockSecret} onChange={(e) => set({ lockSecret: e.target.value })} autoComplete="off" placeholder={job.hasLock ? "••••" : ""} />
            </Field>}
          </div>
          <div className="flex flex-col gap-2">
            <Checkbox label="Under warranty (customer's own — brand / shop warranty)" checked={d.intakeWarranty} onChange={(e) => set({ intakeWarranty: e.target.checked })} />
            {d.intakeWarranty && <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_180px]">
              <Field label="Warranty details"><Input value={d.intakeWarrantyNote} onChange={(e) => set({ intakeWarrantyNote: e.target.value })} maxLength={300} /></Field>
              <Field label="Warranty till"><Input type="date" value={d.intakeWarrantyUntil} onChange={(e) => set({ intakeWarrantyUntil: e.target.value })} /></Field>
            </div>}
          </div>
        </section>
      </EditorLayout>
    </form>
  );
}

function Chips({ label, options, value, onToggle }: { label: string; options: string[]; value: string[]; onToggle: (v: string) => void }) {
  if (!options.length) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[13.5px] font-medium text-ink-soft">{label}</span>
      <div className="flex flex-wrap gap-1.5">{options.map((o) => <Choice key={o} on={value.includes(o)} onClick={() => onToggle(o)}>{o}</Choice>)}</div>
    </div>
  );
}
