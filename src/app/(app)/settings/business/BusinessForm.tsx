"use client";
import { keepFields } from "@/lib/keep-form";
import { useActionState, useState, type ChangeEvent } from "react";
import { saveBusinessForm } from "@/lib/services/business";
import { Alert, Button, Card, Checkbox, Field, Input, Select } from "@/components/ui";
import { SALE_COLUMNS, saleUiSettings, type DiscountKind } from "@/lib/sale-settings";
import { supplierBillRule } from "@/lib/supplier-bill";
import { activeCountries, countryById, countryDefaults, countryLabel, DEFAULT_COUNTRY } from "@/lib/countries";
import { allowedTaxSystems, defaultTaxLabel, defaultTaxSystem, TAX_SYSTEMS, taxSystemOf, VAT_PRESETS } from "@/lib/tax-system";
import { plainSigns } from "@/lib/currency-signs";
import { businessPrintPreview } from "@/lib/print/preview-pref";

/**
 * docs/03 §2a: picking a country fills currency and time zone below as defaults (still editable before Save).
 * The fields are uncontrolled, so this writes their values in the form directly.
 */
function fillFromCountry(e: ChangeEvent<HTMLSelectElement>) {
  const c = countryById(Number(e.target.value)); const f = e.target.form;
  if (!c || !f) return;
  const d = countryDefaults(c);
  const sys = defaultTaxSystem(c);
  for (const [k, val] of Object.entries({ currencyCode: d.currencyCode, currencySymbol: d.currencySymbol, currencyPlacement: d.currencyPlacement, currencyPrecision: d.currencyPrecision, timeZone: d.timeZone, taxSystem: sys, taxLabel1: defaultTaxLabel(c, sys) })) {
    const el = f.elements.namedItem(k) as HTMLInputElement | HTMLSelectElement | null;
    if (el) el.value = String(val);
  }
}

/** "VAT (UAE 5%)" when the country has a preset; switching to it adds those rates in Settings › Taxes. */
function vatLabel(countryId: number) {
  const c = countryById(countryId); const p = c && VAT_PRESETS[c.code];
  return p ? `${p.tax === "VAT" ? "VAT" : `VAT-type (${p.tax})`} — ${c!.name} ${p.standard}%` : "VAT (generic — add your rates)";
}

/** Symbols a business can pick for its currency (the field still takes any text). */
const SYMBOLS: Record<string, string[]> = { SAR: ["\u20c1", "SAR", "﷼"], AED: ["د.إ", "AED", "\u20c3"], INR: ["₹", "Rs."] };
/** Under the Symbol field: the new signs show in the app and on printed bills everywhere (our own font); messages
 *  sent to customers spell them as the code (lib/currency-signs.ts). */
const SYMBOL_HINT: Record<string, string> = {
  SAR: "The official riyal sign \u20c1 (default), SAR or ﷼ — shown on screen and on printed bills on every device; WhatsApp / SMS messages say SAR",
  AED: "د.إ, AED or the new dirham sign \u20c3 — shown on screen and on printed bills on every device; WhatsApp / SMS messages say AED",
};
export function BusinessForm({ b }: { b: Record<string, unknown> }) {
  const [state, formAction, pending] = useActionState(saveBusinessForm, null);
  // the tax systems on offer follow the country picked: GST only for India, VAT for every other country
  const [countryId, setCountryId] = useState(Number(b.countryId) || DEFAULT_COUNTRY.id);
  const country = countryById(countryId) ?? DEFAULT_COUNTRY;
  const systems = TAX_SYSTEMS.filter((t) => allowedTaxSystems(country).includes(t.value));
  const err = state && !state.ok ? state.error : null;
  const v = (k: string) => (b[k] == null ? "" : String(b[k]));
  const pos = ((b.settings as Record<string, unknown> | undefined)?.pos as Record<string, unknown> | undefined) ?? {};
  const sale = saleUiSettings(b.settings);
  const sym = v("currencySymbol") || "₹";
  const mfg = ((b.settings as Record<string, unknown> | undefined)?.manufacturing as Record<string, unknown> | undefined) ?? {};
  const billRule = supplierBillRule(b.settings);
  const payments = ((b.settings as Record<string, unknown> | undefined)?.payments as Record<string, unknown> | undefined) ?? {};
  // docs/39 §12.6 (V2): on a PC whose company is registered in Super admin, these come from Quikpair
  const locked = typeof (b.settings as Record<string, unknown> | undefined)?.registeredV === "number";
  const lockHint = locked ? "🔒 Set by Quikpair" : undefined;
  return (
    <form onSubmit={keepFields(formAction)} data-hotkey-form className="grid items-start gap-3 lg:grid-cols-2">
      <Card className="flex flex-col gap-3">
        <h2 className="font-bold">Identity</h2>
        {state?.ok && <Alert tone="success">Saved.</Alert>}
        {err && <Alert>{err.message}</Alert>}
        {locked && <Alert tone="info">🔒 Set by Quikpair. The name, country and tax number come from your Quikpair account — ask us to change them. Company › Sync company details brings a change here.</Alert>}
        <Field label="Business name" required hint={lockHint} error={err?.fieldErrors?.name}><Input name="name" defaultValue={v("name")} readOnly={locked} className={locked ? "bg-zebra" : undefined} /></Field>
        <Field label="Country" hint="Sets the currency, time zone and mobile number format (+code and digits) — change the currency or time zone below if you need to" error={err?.fieldErrors?.countryId}>
          {locked && <input type="hidden" name="countryId" value={v("countryId")} />}
          <Select name={locked ? undefined : "countryId"} disabled={locked} defaultValue={v("countryId") || String(DEFAULT_COUNTRY.id)} onChange={(e) => { setCountryId(Number(e.target.value)); fillFromCountry(e); }}>
            {activeCountries(Number(b.countryId) || null).map((c) => <option key={c.id} value={c.id}>{countryLabel(c)}</option>)}
          </Select>
        </Field>
        <Field label="Tax system" hint={systems.map((t) => `${t.label}: ${t.hint}`).join(" · ")} error={err?.fieldErrors?.taxSystem}>
          <Select key={countryId} name="taxSystem" defaultValue={countryId === Number(b.countryId) ? taxSystemOf(b as never) : defaultTaxSystem(country)}>
            {systems.map((t) => <option key={t.value} value={t.value}>{t.value === "vat" ? vatLabel(countryId) : t.label}</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Tax label" hint="GSTIN, TRN, VAT no. — printed before the number"><Input name="taxLabel1" defaultValue={v("taxLabel1")} /></Field>
          <Field label="Tax number" hint={lockHint}><Input name="taxNumber1" defaultValue={v("taxNumber1")} readOnly={locked} className={locked ? "bg-zebra" : undefined} /></Field>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Currency code"><Input name="currencyCode" defaultValue={v("currencyCode")} maxLength={3} /></Field>
          <Field label="Symbol" hint={SYMBOL_HINT[v("currencyCode")]}>
            <Input name="currencySymbol" defaultValue={v("currencySymbol")} list="currency-symbols" />
            <datalist id="currency-symbols">{(SYMBOLS[v("currencyCode")] ?? []).map((x) => <option key={x} value={x} />)}</datalist>
          </Field>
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
      <Card className="flex flex-col gap-3 lg:col-start-1">
        <div>
          <h2 className="font-bold">Sale screen</h2>
          <p className="text-[12px] text-ink-soft">What the sale table view shows, and which discount type new bills start with.</p>
        </div>
        <div>
          <div className="mb-1.5 text-[12px] font-semibold text-ink">Columns in the sale table view</div>
          <div className="overflow-hidden rounded-md border border-line">
            {[{ key: "product", label: "Product / item" }, { key: "qty", label: "Qty" }].map((c) => <ColRow key={c.key} label={c.label} locked />)}
            {SALE_COLUMNS.map((c) => <ColRow key={c.key} name={`salecol_${c.key}`} label={c.label} hint={c.hint} defaultChecked={sale.columns[c.key]} />)}
            <ColRow label="Line total" locked />
          </div>
        </div>
        <div>
          <div className="mb-1.5 text-[12px] font-semibold text-ink">Default discount type</div>
          <div className="grid grid-cols-3 gap-3">
            <DiscountField name="disc_line" label="Item discount" hint="Sale table view" value={sale.lineDiscount} sym={sym} />
            <DiscountField name="disc_bill" label="Bill discount" hint="Sale table view" value={sale.billDiscount} sym={sym} />
            <DiscountField name="disc_pos_bill" label="Bill discount" hint="POS" value={sale.posBillDiscount} sym={sym} />
          </div>
        </div>
        <div className="flex items-center gap-3 border-t border-line-soft pt-3">
          <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save settings"}</Button>
          {state?.ok && !pending && <span className="text-[12px] font-medium text-accent">Saved — reload any open sale screen to see it.</span>}
          {err && !pending && <span className="text-[12px] font-medium text-red-700">{err.message}</span>}
        </div>
      </Card>
      <Card className="flex flex-col gap-3 lg:col-start-2 lg:row-span-2 lg:row-start-1">
        <h2 className="font-bold">Selling & stock</h2>
        <Field label="Entered selling prices are"><Select name="sellPriceTax" defaultValue={v("sellPriceTax")}><option value="inclusive">Inclusive of tax</option><option value="exclusive">Exclusive of tax</option></Select></Field>
        <Field label="Default profit %"><Input type="number" step="any" name="defaultProfitPercent" defaultValue={v("defaultProfitPercent")} /></Field>
        <Field label="Costing method"><Select name="costingMethod" defaultValue={v("costingMethod")}><option value="fifo">FIFO (first in, first out)</option><option value="avco">Weighted average</option></Select></Field>
        <Field label="SKU prefix"><Input name="skuPrefix" defaultValue={v("skuPrefix")} placeholder="P" /></Field>
        <Checkbox name="enableProductExpiry" label="Track product expiry" defaultChecked={Boolean(b.enableProductExpiry)} />
        <Field label="Edit / delete bills for (days)" hint="Billed sales and received purchases can be edited or deleted (cancelled) for this many days after billing. 0 = never. A role can have its own days (Settings › Roles); Admin has no limit. Bills sent to ZATCA, an IRN / e-way bill or a UAE e-invoice provider can't be edited or deleted at all — make a return."><Input type="number" min={0} name="transactionEditDays" defaultValue={v("transactionEditDays")} /></Field>
        <h2 className="mt-2 font-bold">POS &amp; billing</h2>
        <Checkbox name="pos_allow_overselling" label="Allow negative stock billing — sell even when stock shows 0; the next purchase/production fills the gap" defaultChecked={pos.allow_overselling !== false} />
        <Checkbox name="pos_require_serial" label="Require serial / IMEI when selling tracked products — a bill of a serial-tracked item must name the unit(s) sold" defaultChecked={pos.require_serial === true} />
        <Checkbox name="pos_print_preview" label="Show print preview — after each bill the receipt is shown first and prints on a tap on Print (off: it prints straight away). A counter can change this for itself under MORE." defaultChecked={pos.print_preview === true} />
        <Checkbox name="print_preview" label="Show print preview for other prints — invoices, quotations, statements, labels and reports open first and print on a tap on Print (off: they print straight away). Each computer can change this for itself on the print page." defaultChecked={businessPrintPreview(b.settings)} />
        <Checkbox name="pos_round_to_whole" label="Round POS totals to the whole rupee" defaultChecked={pos.round_to_whole === true} />
        <Field label="Sell screen" hint="Simple: big tiles, one button per step, plain words (docs/22). Each tablet can switch under More on the sell screen.">
          <Select name="pos_ui_mode" defaultValue={pos.ui_mode === "simple" ? "simple" : "classic"}><option value="classic">Classic (dense, keyboard hotkeys)</option><option value="simple">Simple (touch, for new or older staff)</option></Select>
        </Field>
        <Field label="Sell screen language" hint="Default for the Simple screen; a user's own language (Settings → Users) and each tablet (More → Language) override it.">
          <Select name="pos_language" defaultValue={pos.language === "ml" || pos.language === "hi" ? String(pos.language) : "en"}><option value="en">English</option><option value="ml">മലയാളം (Malayalam)</option><option value="hi">हिन्दी (Hindi)</option></Select>
        </Field>
        <h2 className="mt-2 font-bold">Manufacturing</h2>
        <Checkbox name="mfg_allow_negative" label={"Allow production when an input is short — the input goes negative and the next purchase fills the gap (otherwise finalise is blocked with 'short by X')"} defaultChecked={typeof mfg.allow_negative === "boolean" ? mfg.allow_negative : pos.allow_overselling !== false} />
        {(b.enabledModules as Record<string, boolean> | undefined)?.manufacturing && <>
          <input type="hidden" name="mfg_make_shown" value="1" />
          <Checkbox name="mfg_make_when_sold" label="Take the ingredients out when a recipe item is sold" defaultChecked={mfg.make_when_sold === true} />
          <p className="text-[12px] text-ink-soft">Only for what is not in stock. Cancelling the bill puts the ingredients back. Leave it off if you enter batches after selling, or they are counted twice. Each recipe can be left out on its own.</p>
        </>}
        {(b.enabledModules as Record<string, boolean> | undefined)?.mfg_planning && (() => { const pl = (mfg.planning as Record<string, unknown> | undefined) ?? {}; return <>
          <h3 className="mt-1 text-[13px] font-semibold">Production planning</h3>
          <div className="grid grid-cols-2 gap-3">
            <Field label="'From sales' looks back" hint="days of sales averaged"><Input name="plan_forecast_days" type="number" min={1} max={365} defaultValue={String(pl.forecastDays ?? 28)} /></Field>
            <Field label="…and plans enough for" hint="days of stock"><Input name="plan_cover_days" type="number" min={1} max={120} defaultValue={String(pl.coverDays ?? 7)} /></Field>
          </div>
          <Checkbox name="plan_semi" label="Make semi-finished items: a short ingredient that has its own recipe gets a step to make it first (each plan can change it)" defaultChecked={pl.makeSemiFinished !== false} />
          <Checkbox name="plan_whole" label="Whole batches only: 1.6 batches becomes 2 (each plan can change it)" defaultChecked={pl.wholeBatches === true} />
          <Checkbox name="plan_on_order" label="Count open purchase orders due by the plan date as coming in" defaultChecked={pl.countOnOrder !== false} />
          <Checkbox name="plan_round" label="Buy shortages rounds up to the product's reorder quantity" defaultChecked={pl.roundToOrderQty === true} />
        </>; })()}
        <h2 className="mt-2 font-bold">Payments</h2>
        <Checkbox name="pay_opening_first" label="Customer / supplier payments clear the opening balance first, then the oldest invoices / bills (off: invoices first) — can be switched on each payment" defaultChecked={payments.opening_first !== false} />
        <h2 className="mt-2 font-bold">Purchases</h2>
        <Checkbox name="pur_bill_required" label="Supplier bill no. is required on every purchase" defaultChecked={billRule.required} />
        <Checkbox name="pur_bill_unique" label="Supplier bill no. must be unique per supplier in a financial year — blocks entering the same bill twice" defaultChecked={billRule.unique} />
        <p className="text-[12px] text-ink-soft">Kitchen, Lanes, Repair and the other modules are switched on or off in <a href="/settings/modules" className="text-brand hover:underline">Settings › Modules</a>.</p>
        <div className="pt-2"><Button type="submit" disabled={pending} hotkey="Ctrl+S">{pending ? "Saving…" : "Save settings"}</Button></div>
      </Card>
    </form>
  );
}

/** One row of the column list: a switch-like checkbox, or a locked "always shown" row. */
export function ColRow({ name, label, hint, defaultChecked, locked, disabled, tag }: { name?: string; label: string; hint?: string; defaultChecked?: boolean; locked?: boolean; disabled?: boolean; tag?: string }) {
  const off = locked || disabled;
  return (
    // `relative` keeps the visually-hidden checkbox inside this row: otherwise focusing it on click scrolls the page
    <label className={`relative flex items-center gap-3 border-b border-line-soft px-3 py-2 last:border-b-0 ${off ? "bg-zebra" : "cursor-pointer hover:bg-sel"}`}>
      <input type="checkbox" name={name} defaultChecked={locked || defaultChecked} disabled={off} className="peer sr-only" />
      <span aria-hidden className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors bg-[#d4d8de] peer-checked:bg-brand peer-focus-visible:ring-2 peer-focus-visible:ring-brand/30 ${off ? "opacity-50" : ""} after:absolute after:left-0.5 after:h-3 after:w-3 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:after:translate-x-3`} />
      <span className="min-w-0 flex-1">
        <span className={`block text-[13px] ${disabled ? "text-ink-soft" : "text-ink"}`}>{label}</span>
        {hint && <span className="block text-[11px] text-ink-soft">{hint}</span>}
      </span>
      {locked && <span className="text-[11px] font-medium text-ink-soft">Always shown</span>}
      {tag && <span className="text-[11px] font-medium text-ink-soft">{tag}</span>}
    </label>
  );
}

function DiscountField({ name, label, hint, value, sym }: { name: string; label: string; hint: string; value: DiscountKind; sym: string }) {
  return (
    <Field label={label} hint={hint}>
      <Select name={name} defaultValue={value}>
        <option value="fixed">Fixed amount ({plainSigns(sym)})</option>
        <option value="percentage">Percentage (%)</option>
        <option value="">None — pick each time</option>
      </Select>
    </Field>
  );
}
