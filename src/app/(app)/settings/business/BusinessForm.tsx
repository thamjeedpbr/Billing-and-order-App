"use client";
import { useActionState } from "react";
import { saveBusinessForm } from "@/lib/services/business";
import { Alert, Button, Card, Checkbox, Field, Input, Select } from "@/components/ui";

const MODULES: Array<{ key: string; label: string; desc: string }> = [
  { key: "kitchen", label: "Kitchen / cutting stations", desc: "Orders go to stations, KDS, weight confirmation" },
  { key: "delivery", label: "Delivery", desc: "Delivery orders, zones, riders, COD" },
  { key: "printer", label: "Printers & devices", desc: "Print agent, KOT printers, scales, displays" },
  { key: "manufacturing", label: "Manufacturing", desc: "Recipes / BOM, production orders" },
  { key: "lanes", label: "Lanes (van sales)", desc: "Routes, trips, field collection" },
  { key: "commissions", label: "Staff commissions", desc: "Rules, ledger, payouts" },
];

export function BusinessForm({ b }: { b: Record<string, unknown> & { enabledModules: Record<string, boolean> } }) {
  const [state, formAction, pending] = useActionState(saveBusinessForm, null);
  const err = state && !state.ok ? state.error : null;
  const v = (k: string) => (b[k] == null ? "" : String(b[k]));
  const pos = ((b.settings as Record<string, unknown> | undefined)?.pos as Record<string, unknown> | undefined) ?? {};
  const mfg = ((b.settings as Record<string, unknown> | undefined)?.manufacturing as Record<string, unknown> | undefined) ?? {};
  return (
    <form action={formAction} data-hotkey-form className="grid gap-3 lg:grid-cols-2">
      <Card className="flex flex-col gap-3">
        <h2 className="font-bold">Identity</h2>
        {state?.ok && <Alert tone="success">Saved.</Alert>}
        {err && <Alert>{err.message}</Alert>}
        <Field label="Business name" required error={err?.fieldErrors?.name}><Input name="name" defaultValue={v("name")} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Tax label" hint="e.g. GSTIN"><Input name="taxLabel1" defaultValue={v("taxLabel1")} /></Field>
          <Field label="Tax number"><Input name="taxNumber1" defaultValue={v("taxNumber1")} /></Field>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Currency code"><Input name="currencyCode" defaultValue={v("currencyCode")} maxLength={3} /></Field>
          <Field label="Symbol"><Input name="currencySymbol" defaultValue={v("currencySymbol")} /></Field>
          <Field label="Symbol position"><Select name="currencyPlacement" defaultValue={v("currencyPlacement")}><option value="before">Before (₹100)</option><option value="after">After (100 ₹)</option></Select></Field>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Money decimals"><Input type="number" name="currencyPrecision" defaultValue={v("currencyPrecision")} /></Field>
          <Field label="Qty decimals"><Input type="number" name="quantityPrecision" defaultValue={v("quantityPrecision")} /></Field>
          <Field label="FY starts in month"><Input type="number" name="fyStartMonth" defaultValue={v("fyStartMonth")} min={1} max={12} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Time zone"><Input name="timeZone" defaultValue={v("timeZone")} /></Field>
          <Field label="Date format"><Input name="dateFormat" defaultValue={v("dateFormat")} /></Field>
        </div>
      </Card>
      <Card className="flex flex-col gap-3">
        <h2 className="font-bold">Selling & stock</h2>
        <Field label="Entered selling prices are"><Select name="sellPriceTax" defaultValue={v("sellPriceTax")}><option value="inclusive">Inclusive of tax</option><option value="exclusive">Exclusive of tax</option></Select></Field>
        <Field label="Default profit %"><Input type="number" step="any" name="defaultProfitPercent" defaultValue={v("defaultProfitPercent")} /></Field>
        <Field label="Costing method"><Select name="costingMethod" defaultValue={v("costingMethod")}><option value="fifo">FIFO (first in, first out)</option><option value="avco">Weighted average</option></Select></Field>
        <Field label="SKU prefix"><Input name="skuPrefix" defaultValue={v("skuPrefix")} placeholder="P" /></Field>
        <Checkbox name="enableProductExpiry" label="Track product expiry" defaultChecked={Boolean(b.enableProductExpiry)} />
        <Field label="Allow editing finalised sales for (days)"><Input type="number" name="transactionEditDays" defaultValue={v("transactionEditDays")} /></Field>
        <h2 className="mt-2 font-bold">POS &amp; billing</h2>
        <Checkbox name="pos_allow_overselling" label="Allow negative stock billing — sell even when stock shows 0; the next purchase/production fills the gap" defaultChecked={pos.allow_overselling !== false} />
        <Checkbox name="pos_require_register" label="Cash register must be open before billing" defaultChecked={pos.require_register === true} />
        <Checkbox name="pos_round_to_whole" label="Round POS totals to the whole rupee" defaultChecked={pos.round_to_whole === true} />
        <h2 className="mt-2 font-bold">Manufacturing / cutting</h2>
        <Checkbox name="mfg_allow_negative" label={"Allow production when an input is short — the input goes negative and the next purchase fills the gap (otherwise finalise is blocked with 'short by X')"} defaultChecked={typeof mfg.allow_negative === "boolean" ? mfg.allow_negative : pos.allow_overselling !== false} />
        <h2 className="mt-2 font-bold">Modules</h2>
        <p className="text-[12px] text-ink-soft">Switched-off modules disappear from menus and permissions.</p>
        {MODULES.map((m) => <Checkbox key={m.key} name={`module_${m.key}`} label={`${m.label} — ${m.desc}`} defaultChecked={Boolean(b.enabledModules?.[m.key])} />)}
        <div className="pt-2"><Button type="submit" disabled={pending} hotkey="Ctrl+S">{pending ? "Saving…" : "Save settings"}</Button></div>
      </Card>
    </form>
  );
}
