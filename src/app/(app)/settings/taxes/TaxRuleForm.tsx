"use client";
import { keepFields } from "@/lib/keep-form";
import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { saveTaxRuleForm, deleteTaxRule } from "@/lib/services/tax-rules";
import { Alert, Button, Checkbox, Field, Input, LinkButton, Select } from "@/components/ui";
import { useConfirm } from "@/components/ui/useConfirm";

type Rule = { id: number; taxCategoryId: number; name: string | null; supplyType: string | null; customerType: string | null; effectiveFrom: string; effectiveTo: string | null; priority: number; components: Array<{ component: string; rate: number }>; isActive: boolean };

export function TaxRuleForm({ categories, initial, categoryId }: { categories: Array<{ id: number; name: string }>; initial: Rule | null; categoryId: number | null }) {
  const [state, formAction, pending] = useActionState(saveTaxRuleForm, null);
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  useEffect(() => { if (state?.ok) router.push("/settings/taxes"); }, [state, router]);
  const err = state && !state.ok ? state.error : null;
  const comps = initial ? initial.components.map((c) => `${c.component}:${c.rate}`).join(", ") : "";
  return (<>
    <form onSubmit={keepFields(formAction)} data-hotkey-form className="flex flex-col gap-3">
      {err && err.code !== "VALIDATION" && <Alert>{err.message}</Alert>}
      <input type="hidden" name="id" value={initial?.id ?? ""} />
      <Field label="Tax category" required error={err?.fieldErrors?.taxCategoryId}>
        <Select name="taxCategoryId" defaultValue={String(initial?.taxCategoryId ?? categoryId ?? "")} required>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
      </Field>
      <Field label="Rule name"><Input name="name" defaultValue={initial?.name ?? ""} placeholder="GST 18% intra-state" /></Field>
      <Field label="Applies to supply type" hint="Blank = any">
        <Select name="supplyType" defaultValue={initial?.supplyType ?? ""}><option value="">Any</option><option value="intra_state">Intra-state (CGST+SGST)</option><option value="inter_state">Inter-state (IGST)</option><option value="export">Export</option><option value="sez">SEZ</option></Select>
      </Field>
      <Field label="Customer type" hint="Blank = any">
        <Select name="customerType" defaultValue={initial?.customerType ?? ""}><option value="">Any</option><option value="registered">GST registered</option><option value="unregistered">Unregistered</option></Select>
      </Field>
      <Field label="Components" required hint="CODE:rate pairs — e.g. CGST:9, SGST:9  ·  IGST:18  ·  leave blank for 0 %" error={err?.fieldErrors?.components}>
        <Input name="components" defaultValue={comps} placeholder="CGST:9, SGST:9" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Effective from" required error={err?.fieldErrors?.effectiveFrom}><Input type="date" name="effectiveFrom" defaultValue={initial?.effectiveFrom ?? "1900-01-01"} /></Field>
        <Field label="Effective to" hint="Blank = open"><Input type="date" name="effectiveTo" defaultValue={initial?.effectiveTo ?? ""} /></Field>
      </div>
      <Field label="Priority" hint="Higher wins when several rules match"><Input type="number" name="priority" defaultValue={initial?.priority ?? 0} /></Field>
      <Checkbox name="isActive" label="Active" defaultChecked={initial?.isActive ?? true} />
      <div className="flex gap-2 pt-2">
        <Button type="submit" disabled={pending} hotkey="Ctrl+S">{pending ? "Saving…" : "Save rule"}</Button>
        <LinkButton href="/settings/taxes" variant="secondary" hotkey="Esc" data-hotkey="cancel">Cancel</LinkButton>
        {initial && <button type="button" className="ml-auto text-sm font-semibold text-red-700" onClick={async () => { if (await ask({ title: "Delete tax rule", message: "Delete this rule? Documents already taxed by it keep their figures.", confirmLabel: "Delete" })) { await deleteTaxRule(initial.id); router.push("/settings/taxes"); router.refresh(); } }}>Delete</button>}
      </div>
    </form>
    {confirmDialog}
  </>);
}
