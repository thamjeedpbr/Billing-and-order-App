"use client";
import { createPortal } from "react-dom";
import { Icon } from "@/components/shell/icons";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { searchCustomersAction, quickAddCustomerAction } from "@/lib/services/sales";
import { createAndConfirmRental, createRental, quoteRentalAction, searchRentable, updateRental } from "@/app/(app)/rentals/actions";
import type { RentableItem } from "@/lib/services/rental-queries";
import { Alert, Badge, Button, Checkbox, EmptyState, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { fmt, fmtPlain } from "@/components/documents/money";
import { fromLocalInput, preset, toLocalInput } from "./util";
import { PhoneInput } from "@/components/phone/PhoneInput";
import { PhoneText } from "@/components/phone/PhoneText";
import { plainSigns } from "@/lib/currency-signs";

type Customer = { id: number; name: string; mobile: string | null };
type RateOpt = { tier: string; hours: number; price: string };
type ManualRow = { tier: string; hours: number; units: string; unitPrice: string };
/** force: "" = cheapest mix (auto), "tier:hours" = charge on that tier only, "manual" = the breakdown typed below */
type Line = { key: string; productId: number; name: string; tracking: "unit" | "bulk"; qty: string; serialId: number | null; units: RentableItem["units"]; insurance: boolean; hasInsurance: boolean; depositAmount: string; priceOverride: string; overrideReason: string; rates: RateOpt[]; force: string; manual: ManualRow[]; startAt: string; endAt: string };
type Breakdown = Array<{ tier: string; hours: number; units: number; unitPrice: string; amount: string }>;
type Quote = { lines: Array<{ productId: number; serialId: number | null; label: string; rent: string; computedRent: string; autoRent: string; pricingMode: string; breakdown: Breakdown; insurance: string; deposit: string; hours: number }>; addons: Array<{ name: string; unitPrice: string; qty: string; amount: string }>; totals: { rent: string; insurance: string; subtotal: string; discount: string; delivery: string; pickup: string; addons: string; total: string; deposit: string; tax: string; preTax: string } };
export type TaxOpt = { id: number; name: string };
const TIER_NAME: Record<string, string> = { hour: "Hour", half_day: "Half day", day: "Day", week: "Week", fortnight: "Fortnight", month: "Month" };
const tierName = (r: { tier: string; hours: number }) => TIER_NAME[r.tier] ?? (r.hours % 24 === 0 ? `${r.hours / 24} day block` : `${r.hours} h block`);
type Delivery = { required: boolean; address: string | null; charge: number; pickupCharge: number; at: string | null; pickupAt: string | null; taxCategoryId: number | null; taxInclusive: boolean };
export type AddonDef = { id: number; name: string; productId: number | null; product: string | null; pricing: string; flatPrice: string | null };
type PickedAddon = { key: string; addonId: number | null; name: string; price: string; productId: number | null; qty: string };

export type RentalEditorInitial = {
  id: number; rentNo: string; status: string; contact: Customer; locationId: number; startAt: string; endAt: string; notes: string | null;
  discountType: "fixed" | "percentage" | null; discountValue: string; delivery: Delivery;
  commissionAgentId?: number | null; insuranceTerms?: string | null;
  /** `startAt` / `endAt`: the line's own dates when they differ from the rental's (null = the rental's) */
  lines: Array<{ productId: number; name: string; tracking: "unit" | "bulk"; qty: string; serialId: number | null; serial: string | null; insurance: boolean; deposit: string; priceOverride: string | null; overrideReason: string | null; rates: RateOpt[]; pricingMode: string; breakdown: Breakdown; startAt?: string | null; endAt?: string | null }>;
};
/** The New rental screen opened from the availability desk / calendar (lib/rental-prefill): window and items. */
export type RentalPrefillView = { start: string | null; end: string | null; locationId: number | null; items: Array<{ item: RentableItem; qty: number; serialId: number | null }> };

let k = 0;
const key = () => `l${++k}`;

const newLine = (it: RentableItem, qty: number, serialId: number | null): Line => ({ key: key(), productId: it.id, name: it.name, tracking: it.tracking, qty: String(qty), serialId, units: it.units, insurance: false, hasInsurance: it.rates.some((r) => r.insurancePrice != null), depositAmount: "", priceOverride: "", overrideReason: "", rates: it.rates.map((r) => ({ tier: r.tier, hours: r.hours, price: r.price })), force: "", manual: [], startAt: "", endAt: "" });

export function RentalEditor({ fleets, sym, canEditPrice, initial, addonDefs = [], taxes = [], prefill, agents = [], insuranceDefault = "" }: { fleets: Array<{ id: number; name: string }>; sym: string; canEditPrice: boolean; initial?: RentalEditorInitial; addonDefs?: AddonDef[]; taxes?: TaxOpt[]; prefill?: RentalPrefillView; agents?: Array<{ id: number; name: string }>; insuranceDefault?: string }) {
  const router = useRouter();
  const [customer, setCustomer] = useState<Customer | null>(initial?.contact ?? null);
  const [locationId, setLocationId] = useState<number>(initial?.locationId ?? (prefill?.locationId && fleets.some((f) => f.id === prefill.locationId) ? prefill.locationId : fleets[0]?.id ?? 0));
  const p0 = useMemo(() => preset("1d"), []);
  const [start, setStart] = useState(initial ? toLocalInput(initial.startAt) : prefill?.start ?? p0.start);
  const [end, setEnd] = useState(initial ? toLocalInput(initial.endAt) : prefill?.end ?? (prefill?.start ? toLocalInput(new Date(new Date(prefill.start).getTime() + 86400000).toISOString()) : p0.end));
  const [agentId, setAgentId] = useState<number | null>(initial?.commissionAgentId ?? null);
  const [insuranceTerms, setInsuranceTerms] = useState(initial?.insuranceTerms ?? "");
  // "Today 8–8" on an item with a half-day tier: bill it as a half day (no price permission needed, ≤ 12 h)
  const [todayPreset, setTodayPreset] = useState(false);
  const [halfDay, setHalfDay] = useState(false);
  const [lines, setLines] = useState<Line[]>(() => initial ? initial.lines.map((l) => ({
    key: key(), productId: l.productId, name: l.name, tracking: l.tracking, qty: String(Number(l.qty)), serialId: l.serialId,
    units: l.serialId ? [{ id: l.serialId, serial: l.serial ?? "", free: true }] : [], insurance: l.insurance, hasInsurance: true,
    depositAmount: String(Number(l.deposit)), priceOverride: l.priceOverride ? String(Number(l.priceOverride)) : "", overrideReason: l.overrideReason ?? "",
    rates: l.rates, force: l.pricingMode === "forced" && l.breakdown[0] ? `${l.breakdown[0].tier}:${l.breakdown[0].hours}` : l.pricingMode === "manual" ? "manual" : "",
    manual: l.pricingMode === "manual" ? l.breakdown.map((b) => ({ tier: b.tier, hours: b.hours, units: String(b.units), unitPrice: String(Number(b.unitPrice)) })) : [],
    startAt: l.startAt ? toLocalInput(l.startAt) : "", endAt: l.endAt ? toLocalInput(l.endAt) : "",
  })) : (prefill?.items ?? []).map((p) => newLine(p.item, p.item.tracking === "unit" ? 1 : p.qty, p.item.tracking === "unit" ? p.serialId ?? p.item.units.find((u) => u.free)?.id ?? null : null)));
  const [delivery, setDelivery] = useState<Delivery>(initial?.delivery ? { ...initial.delivery, at: toLocalInput(initial.delivery.at), pickupAt: toLocalInput(initial.delivery.pickupAt) } : { required: false, address: null, charge: 0, pickupCharge: 0, at: null, pickupAt: null, taxCategoryId: null, taxInclusive: true });
  const [discountType, setDiscountType] = useState<"fixed" | "percentage">(initial?.discountType ?? "fixed");
  const [discountValue, setDiscountValue] = useState(initial ? String(Number(initial.discountValue)) : "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  // add-ons are picked here only for a new rental; afterwards the rental page's Add-ons card changes them
  const [addons, setAddons] = useState<PickedAddon[]>([]);
  const [quoteRes, setQuote] = useState<Quote | null>(null);
  const [quoteErrRes, setQuoteErr] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start$] = useTransition();
  const startIso = fromLocalInput(start), endIso = fromLocalInput(end);
  const datesOk = !!startIso && !!endIso && endIso > startIso;

  const halfDayRate = (l: Line) => l.rates.find((r) => r.tier === "half_day");
  const offerHalfDay = todayPreset && lines.some((l) => halfDayRate(l)) && datesOk && (new Date(endIso).getTime() - new Date(startIso).getTime()) <= 12 * 3600000;
  const payload = () => ({
    id: initial?.id ?? null, contactId: customer?.id ?? null, locationId, startAt: startIso, endAt: endIso,
    commissionAgentId: agents.length ? agentId : null, insuranceTerms: insuranceTerms.trim() || null,
    lines: lines.map((l) => {
      const hd = offerHalfDay && halfDay && !l.force ? halfDayRate(l) : undefined;
      const [ft, fh] = l.force && l.force !== "manual" ? l.force.split(":") : [];
      const own = l.startAt && l.endAt ? { startAt: fromLocalInput(l.startAt) || null, endAt: fromLocalInput(l.endAt) || null } : { startAt: null, endAt: null };
      return {
        ...own,
        productId: l.productId, qty: l.qty, serialId: l.serialId, insurance: l.insurance, depositAmount: l.depositAmount === "" ? null : l.depositAmount, priceOverride: canEditPrice && l.priceOverride !== "" ? l.priceOverride : null, overrideReason: l.overrideReason || null,
        forceTier: canEditPrice && ft ? { tier: ft, hours: Number(fh) || null } : hd ? { tier: "half_day", hours: hd.hours } : null,
        manualBreakdown: canEditPrice && l.force === "manual" ? l.manual.filter((m) => m.units !== "" && m.unitPrice !== "").map((m) => ({ tier: m.tier, hours: m.hours, units: m.units, unitPrice: m.unitPrice })) : null,
      };
    }),
    discountType: canEditPrice && Number(discountValue) > 0 ? discountType : null, discountValue: canEditPrice ? discountValue || 0 : 0,
    delivery: { required: delivery.required, address: delivery.address, charge: delivery.charge, pickupCharge: delivery.pickupCharge, at: delivery.at ? fromLocalInput(delivery.at) || null : null, pickupAt: delivery.pickupAt ? fromLocalInput(delivery.pickupAt) || null : null, taxCategoryId: delivery.taxCategoryId, taxInclusive: delivery.taxInclusive }, notes: notes || null,
    addons: initial ? [] : addons.map((a) => ({ addonId: a.addonId, name: a.addonId ? null : a.name || null, price: a.addonId ? null : a.price === "" ? null : a.price, productId: a.productId, qty: a.qty || 1 })),
  });

  // the server prices every change (debounced); the screen only shows its figures
  const body = JSON.stringify(payload());
  // nothing to price yet: no figures shown (derived here, not reset from the effect)
  const canQuote = lines.length > 0 && datesOk && !!locationId;
  const quote = canQuote ? quoteRes : null, quoteErr = canQuote ? quoteErrRes : null;
  useEffect(() => {
    if (!canQuote) return;
    const t = setTimeout(async () => {
      const r = await quoteRentalAction(JSON.parse(body));
      if (r.ok) { setQuote(r.data as Quote); setQuoteErr(null); } else setQuoteErr(r.error.message);
    }, 300);
    return () => clearTimeout(t);
  }, [body, canQuote]);

  const set = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const add = (it: RentableItem) => {
    setLines((ls) => {
      if (it.tracking === "bulk") {
        const i = ls.findIndex((l) => l.productId === it.id);
        if (i >= 0) return ls.map((l, j) => (j === i ? { ...l, qty: String(Number(l.qty) + 1) } : l));
      }
      const taken = new Set(ls.map((l) => l.serialId).filter(Boolean));
      const unit = it.units.find((u) => u.free && !taken.has(u.id));
      return [...ls, newLine(it, 1, it.tracking === "unit" ? unit?.id ?? null : null)];
    });
  };

  const [picking, setPicking] = useState(false);
  /** phones: "−" in the Add items list — one less of a bulk item, or the last unit taken off */
  const less = (id: number) => setLines((ls) => {
    const i = ls.findLastIndex((l) => l.productId === id); if (i < 0) return ls;
    return ls[i]!.tracking === "bulk" && Number(ls[i]!.qty) > 1 ? ls.map((l, j) => (j === i ? { ...l, qty: String(Number(l.qty) - 1) } : l)) : ls.filter((_, j) => j !== i);
  });

  const submit = (confirm: boolean) => start$(async () => {
    setErr(null);
    if (!customer) { setErr("Pick a customer"); return; }
    if (!datesOk) { setErr("The end must be after the start"); return; }
    const data = payload();
    const r = confirm ? await createAndConfirmRental(data) : initial ? await updateRental({ ...data, id: initial.id }) : await createRental({ ...data, id: null });
    if (r.ok) { toast(confirm ? `${r.data.rentNo} booked` : `${r.data.rentNo} saved`); router.push(`/rentals/${r.data.id}`); router.refresh(); }
    else setErr(r.error.message + (r.error.fieldErrors ? ` — ${Object.values(r.error.fieldErrors).flat()[0] ?? ""}` : ""));
  });

  const q = (i: number) => quote?.lines[i];
  const editingConfirmed = initial?.status === "confirmed";
  if (!fleets.length) return (
    <EmptyState title="Set up rentals first" hint="Pick the fleet location where the units kept for rent live (keep it apart from the counter so the POS never sells them), then set rates on the items you rent out."
      action={<div className="flex gap-2"><LinkButton href="/settings/rental" variant="primary">Choose fleet location</LinkButton><LinkButton href="/rentals/items">Rental items &amp; rates</LinkButton></div>} />
  );
  return (
    <form className="contents" data-hotkey-form onSubmit={(e) => { e.preventDefault(); submit(!initial || initial.status === "draft" ? true : false); }}>
      <EditorLayout backHref={initial ? `/rentals/${initial.id}` : "/rentals"} title={initial ? `Edit ${initial.rentNo}` : "New rental"} subtitle="Customer, dates and items — prices come from the item rates"
        hints={[["Ctrl+S", initial && initial.status !== "draft" ? "Save" : "Confirm"], ["Esc", "Cancel"]]}
        side={<>
          <SideSection title="Customer">
            <CustomerPicker value={customer} onChange={setCustomer} />
          </SideSection>
          <SideSection title="Dates">
            <div className="flex flex-wrap gap-1">
              {([["today", "Today 8–8"], ["1d", "1 day"], ["3d", "3 days"], ["1w", "1 week"], ["1m", "1 month"]] as const).map(([v, label]) => (
                <button key={v} type="button" className="rounded-md border border-line px-2 py-1 text-[12.5px] hover:border-accent" onClick={() => { const p = preset(v); setStart(p.start); setEnd(p.end); setTodayPreset(v === "today"); setHalfDay(false); }}>{label}</button>
              ))}
            </div>
            {offerHalfDay && <Checkbox label="Bill as half day" checked={halfDay} onChange={(e) => setHalfDay(e.target.checked)} />}
            <Field label="Start" required><Input type="datetime-local" value={start} onChange={(e) => { setStart(e.target.value); setTodayPreset(false); }} required /></Field>
            <Field label="End" required><Input type="datetime-local" value={end} onChange={(e) => { setEnd(e.target.value); setTodayPreset(false); }} required /></Field>
            {fleets.length > 1 && <Field label="From fleet"><Select value={locationId} onChange={(e) => setLocationId(Number(e.target.value))} disabled={editingConfirmed}>{fleets.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select></Field>}
          </SideSection>
          <SideSection title="Delivery">
            <Checkbox label="Deliver to the customer" checked={delivery.required} onChange={(e) => setDelivery({ ...delivery, required: e.target.checked })} />
            {delivery.required && <>
              <Field label="Address"><Textarea rows={2} value={delivery.address ?? ""} onChange={(e) => setDelivery({ ...delivery, address: e.target.value })} /></Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Deliver at"><Input type="datetime-local" value={delivery.at ?? ""} onChange={(e) => setDelivery({ ...delivery, at: e.target.value || null })} /></Field>
                <Field label="Delivery charge"><Input inputMode="decimal" value={delivery.charge || ""} onChange={(e) => setDelivery({ ...delivery, charge: Number(e.target.value) || 0 })} /></Field>
                <Field label="Pick up at"><Input type="datetime-local" value={delivery.pickupAt ?? ""} onChange={(e) => setDelivery({ ...delivery, pickupAt: e.target.value || null })} /></Field>
                <Field label="Pickup charge"><Input inputMode="decimal" value={delivery.pickupCharge || ""} onChange={(e) => setDelivery({ ...delivery, pickupCharge: Number(e.target.value) || 0 })} /></Field>
              </div>
              {(delivery.charge > 0 || delivery.pickupCharge > 0) && <div className="grid grid-cols-[1fr_auto] items-end gap-2">
                <Field label="Tax on these charges"><Select value={delivery.taxCategoryId ?? ""} onChange={(e) => setDelivery({ ...delivery, taxCategoryId: e.target.value ? Number(e.target.value) : null })}><option value="">No tax</option>{taxes.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
                {delivery.taxCategoryId != null && <div className="pb-2"><Checkbox label="Included" checked={delivery.taxInclusive} onChange={(e) => setDelivery({ ...delivery, taxInclusive: e.target.checked })} /></div>}
              </div>}
            </>}
          </SideSection>
          {!initial && (addonDefs.length > 0 || canEditPrice) && <SideSection title="Add-ons">
            <AddonPicker defs={addonDefs} items={[...new Map(lines.map((l) => [l.productId, { productId: l.productId, name: l.name }])).values()]} picked={addons} setPicked={setAddons} quoted={quote?.addons ?? []} canTypePrice={canEditPrice} sym={sym} />
          </SideSection>}
          {canEditPrice && <SideSection title="Discount">
            <div className="grid grid-cols-[1fr_110px] gap-2">
              <Input inputMode="decimal" value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} placeholder="0" aria-label="Discount" />
              <Select value={discountType} onChange={(e) => setDiscountType(e.target.value as "fixed" | "percentage")} aria-label="Discount type"><option value="fixed">{plainSigns(sym)}</option><option value="percentage">%</option></Select>
            </div>
          </SideSection>}
          {agents.length > 0 && <SideSection title="Commission">
            <Field label="Commission agent"><Select value={agentId ?? ""} onChange={(e) => setAgentId(e.target.value ? Number(e.target.value) : null)}><option value="">— who makes it —</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
          </SideSection>}
          {lines.some((l) => l.insurance) && <SideSection title="Insurance terms">
            <Textarea rows={3} value={insuranceTerms} onChange={(e) => setInsuranceTerms(e.target.value)} placeholder={insuranceDefault || "The shop's insurance terms (Settings › Rental)"} />
            <p className="text-[11px] text-ink-soft">Only for this rental; leave empty to print the shop&apos;s terms.</p>
          </SideSection>}
          <SideSection title="Notes"><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Shown to staff only" /></SideSection>
        </>}
        footer={<div className="flex flex-col gap-2">
          <dl className="grid grid-cols-[1fr_auto] gap-y-0.5 text-[12.5px]">
            <dt className="text-ink-soft">Rent</dt><dd className="text-right tabular-nums">{fmt(quote?.totals.rent ?? 0, sym)}</dd>
            {Number(quote?.totals.insurance) > 0 && <><dt className="text-ink-soft">Insurance</dt><dd className="text-right tabular-nums">{fmt(quote!.totals.insurance, sym)}</dd></>}
            {Number(quote?.totals.addons) > 0 && <><dt className="text-ink-soft">Add-ons</dt><dd className="text-right tabular-nums">{fmt(quote!.totals.addons, sym)}</dd></>}
            {Number(quote?.totals.discount) > 0 && <><dt className="text-ink-soft">Discount</dt><dd className="text-right tabular-nums text-accent">−{fmt(quote!.totals.discount, sym)}</dd></>}
            {Number(quote?.totals.delivery) + Number(quote?.totals.pickup) > 0 && <><dt className="text-ink-soft">Delivery & pickup</dt><dd className="text-right tabular-nums">{fmt(Number(quote!.totals.delivery) + Number(quote!.totals.pickup), sym)}</dd></>}
            {Number(quote?.totals.tax) > 0 && <><dt className="text-ink-soft">Tax{Number(quote!.totals.total) > Number(quote!.totals.preTax) - Number(quote!.totals.discount) + 0.005 ? " (added)" : " (included)"}</dt><dd className="text-right tabular-nums">{fmt(quote!.totals.tax, sym)}</dd></>}
            <dt className="text-ink-soft">Deposit (held, refundable)</dt><dd className="text-right tabular-nums">{fmt(quote?.totals.deposit ?? 0, sym)}</dd>
          </dl>
          <div className="flex items-end justify-between"><span className="text-[12.5px] font-semibold text-ink-soft">Rental total</span><span className="text-[22px] font-semibold leading-none tabular-nums text-accent">{fmt(quote?.totals.total ?? 0, sym)}</span></div>
          {initial && initial.status !== "draft"
            ? <div className="grid grid-cols-5 gap-2"><LinkButton href={`/rentals/${initial.id}`} variant="secondary" className="col-span-2">Cancel</LinkButton><Button type="button" disabled={pending} onClick={() => submit(false)} hotkey="Ctrl+S" className="col-span-3">{pending ? "Saving…" : "Save changes"}</Button></div>
            : <div className="grid grid-cols-5 gap-2"><Button type="button" variant="secondary" disabled={pending} onClick={() => submit(false)} className="col-span-2">Save as quote</Button><Button type="submit" variant="money" disabled={pending} hotkey="Ctrl+S" className="col-span-3">{pending ? "Saving…" : "Confirm"}</Button></div>}
        </div>}>
        {err && <div className="mb-3"><Alert>{err}</Alert></div>}
        {quoteErr && lines.length > 0 && <div className="mb-3"><Alert tone="info">{quoteErr}</Alert></div>}
        <div className="max-sm:hidden"><ItemSearch locationId={locationId} start={startIso} end={endIso} excludeRentalId={initial?.id ?? null} onPick={add} sym={sym} /></div>
        <button type="button" onClick={() => setPicking(true)} className="flex h-[52px] w-full items-center justify-center gap-2 rounded-xl border border-dashed border-accent bg-white text-[16px] font-semibold text-accent-2 active:bg-brand-soft sm:hidden"><Icon name="plus" className="h-5 w-5" />{lines.length ? "Add more items" : "Add items to rent"}</button>
        {picking && <PhonePicker locationId={locationId} start={startIso} end={endIso} excludeRentalId={initial?.id ?? null} sym={sym} lines={lines} total={quote?.totals.rent ?? null} onPick={add} onLess={less} onClose={() => setPicking(false)} />}
        <div className={`mt-3 overflow-auto${lines.length ? "" : " max-sm:hidden"} rounded-md border border-line bg-white shadow-[var(--shadow)]`}>
          <table className="dt">
            <thead><tr><th>Item</th><th className="w-24 num">Qty</th><th className="w-44">Unit</th><th>Period</th><th className="w-20">Insure</th><th className="w-28 num">Deposit</th>{canEditPrice && <th className="w-40">Price change</th>}<th className="w-28 num">Rent</th><th className="w-8" /></tr></thead>
            <tbody>
              {lines.length === 0 && <tr><td colSpan={9} className="py-8 text-center text-ink-soft">Search above and add the items to rent.</td></tr>}
              {lines.map((l, i) => (
                <tr key={l.key}>
                  <td><div className="font-medium">{l.name}</div><div className="text-[11px] text-ink-soft">{l.tracking === "unit" ? "by unit" : "bulk"}</div></td>
                  <td>{l.tracking === "unit" ? <span className="block text-right tabular-nums">1</span> : <Input value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} inputMode="decimal" className="!h-[30px] text-right tabular-nums" />}</td>
                  <td>{l.tracking === "unit" ? (
                    <Select value={l.serialId ?? ""} onChange={(e) => set(i, { serialId: e.target.value ? Number(e.target.value) : null })} className="!h-[30px]">
                      <option value="">Pick at Confirm</option>
                      {l.units.map((u) => <option key={u.id} value={u.id} disabled={!u.free && u.id !== l.serialId}>{u.serial}{u.free ? "" : " (booked)"}</option>)}
                    </Select>) : <span className="text-[12px] text-ink-soft">—</span>}</td>
                  <td className="text-[12.5px]">{q(i)?.label ?? "…"}
                    {l.startAt || l.endAt ? <div className="mt-1 flex flex-col gap-1">
                      <Input type="datetime-local" value={l.startAt} onChange={(e) => set(i, { startAt: e.target.value })} className="!h-[26px] text-[12px]" aria-label="Line start" />
                      <Input type="datetime-local" value={l.endAt} onChange={(e) => set(i, { endAt: e.target.value })} className="!h-[26px] text-[12px]" aria-label="Line end" />
                      <button type="button" className="self-start text-[11px] text-ink-soft hover:underline" onClick={() => set(i, { startAt: "", endAt: "" })}>Use the rental&apos;s dates</button>
                    </div> : <button type="button" className="block text-[11px] text-accent hover:underline" onClick={() => set(i, { startAt: start, endAt: end })}>Own dates…</button>}</td>
                  <td>{l.hasInsurance ? <input type="checkbox" checked={l.insurance} onChange={(e) => set(i, { insurance: e.target.checked })} aria-label="Insurance" /> : <span className="text-[11px] text-ink-soft">—</span>}{Number(q(i)?.insurance) > 0 && <div className="text-[11px] tabular-nums text-ink-soft">{fmt(q(i)!.insurance, sym)}</div>}</td>
                  <td><Input value={l.depositAmount} onChange={(e) => set(i, { depositAmount: e.target.value })} placeholder={q(i)?.deposit ? String(Number(q(i)!.deposit)) : "default"} inputMode="decimal" className="!h-[30px] text-right tabular-nums" /></td>
                  {canEditPrice && <td>
                    <Select value={l.force} onChange={(e) => {
                      const v = e.target.value;
                      const seed = q(i)?.breakdown?.length ? q(i)!.breakdown.map((b) => ({ tier: b.tier, hours: b.hours, units: String(b.units), unitPrice: String(Number(b.unitPrice)) })) : l.rates.slice(0, 1).map((r) => ({ tier: r.tier, hours: r.hours, units: "1", unitPrice: String(Number(r.price)) }));
                      set(i, { force: v, manual: v === "manual" && !l.manual.length ? seed : l.manual });
                    }} className="!h-[30px]" aria-label="Charge as">
                      <option value="">Cheapest mix</option>
                      {l.rates.map((r) => <option key={`${r.tier}:${r.hours}`} value={`${r.tier}:${r.hours}`}>Only {tierName(r).toLowerCase()} ({fmtPlain(r.price, sym)})</option>)}
                      <option value="manual">Type the breakdown…</option>
                    </Select>
                    {l.force === "manual" && <ManualRows rows={l.manual} rates={l.rates} sym={sym} onChange={(m) => set(i, { manual: m })} />}
                    <Input value={l.priceOverride} onChange={(e) => set(i, { priceOverride: e.target.value })} placeholder="or type the rent" inputMode="decimal" className="mt-1 !h-[30px] text-right tabular-nums" aria-label="Rent override" />{l.priceOverride !== "" && <Input value={l.overrideReason} onChange={(e) => set(i, { overrideReason: e.target.value })} placeholder="why?" className="mt-1 !h-[30px]" />}</td>}
                  <td className="num font-semibold">{q(i) ? fmt(q(i)!.rent, sym) : "…"}{q(i) && q(i)!.rent !== q(i)!.autoRent && <div className="text-[11px] font-normal text-ink-soft line-through">{fmt(q(i)!.autoRent, sym)}</div>}</td>
                  <td><button type="button" className="rounded px-1.5 text-ink-soft hover:bg-red-50 hover:text-red-700" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label="Remove"><span className="max-sm:hidden">✕</span><span className="sm:hidden">Remove</span></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </EditorLayout>
    </form>
  );
}

/** A breakdown typed by hand: tier (from the item's rates), units, price per unit. The server works out the amounts. */
function ManualRows({ rows, rates, sym, onChange }: { rows: ManualRow[]; rates: RateOpt[]; sym: string; onChange: (r: ManualRow[]) => void }) {
  const set = (i: number, p: Partial<ManualRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <div className="mt-1 flex flex-col gap-1 rounded-md bg-zebra p-1">
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-[1fr_44px_64px_16px] items-center gap-1">
          <Select value={`${r.tier}:${r.hours}`} onChange={(e) => { const rt = rates.find((x) => `${x.tier}:${x.hours}` === e.target.value); if (rt) set(i, { tier: rt.tier, hours: rt.hours, unitPrice: String(Number(rt.price)) }); }} className="!h-[26px] text-[12px]" aria-label="Tier">
            {rates.map((x) => <option key={`${x.tier}:${x.hours}`} value={`${x.tier}:${x.hours}`}>{tierName(x)}</option>)}
          </Select>
          <Input value={r.units} onChange={(e) => set(i, { units: e.target.value })} inputMode="numeric" className="!h-[26px] text-right text-[12px] tabular-nums" aria-label="Units" />
          <Input value={r.unitPrice} onChange={(e) => set(i, { unitPrice: e.target.value })} inputMode="decimal" className="!h-[26px] text-right text-[12px] tabular-nums" aria-label={`Price per unit (${sym})`} />
          <button type="button" className="text-ink-soft hover:text-red-700" onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label="Remove tier">✕</button>
        </div>
      ))}
      {rates[0] && <button type="button" className="self-start text-[11.5px] text-accent hover:underline" onClick={() => onChange([...rows, { tier: rates[0]!.tier, hours: rates[0]!.hours, units: "1", unitPrice: String(Number(rates[0]!.price)) }])}>+ tier</button>}
    </div>
  );
}

/** Add-ons for a new rental: pick defined ones (or type a one-off with rental.edit_price); the server prices them. */
function AddonPicker({ defs, items, picked, setPicked, quoted, canTypePrice, sym }: { defs: AddonDef[]; items: Array<{ productId: number; name: string }>; picked: PickedAddon[]; setPicked: (f: (p: PickedAddon[]) => PickedAddon[]) => void; quoted: Array<{ amount: string }>; canTypePrice: boolean; sym: string }) {
  const onRental = new Set(items.map((i) => i.productId));
  const offer = defs.filter((d) => !d.productId || onRental.has(d.productId));
  const [sel, setSel] = useState<string>("");
  const set = (i: number, p: Partial<PickedAddon>) => setPicked((xs) => xs.map((x, j) => (j === i ? { ...x, ...p } : x)));
  return (
    <div className="flex flex-col gap-2">
      {picked.map((a, i) => (
        <div key={a.key} className="rounded-md border border-line px-2 py-1.5 text-[12.5px]">
          <div className="flex items-center gap-2">
            {a.addonId ? <span className="flex-1 font-medium">{a.name}</span> : <Input value={a.name} onChange={(e) => set(i, { name: e.target.value })} placeholder="Name" className="!h-[28px] flex-1" aria-label="Add-on name" />}
            <span className="tabular-nums text-ink-soft">{quoted[i] ? fmt(quoted[i]!.amount, sym) : "…"}</span>
            <button type="button" className="rounded px-1 text-ink-soft hover:bg-red-50 hover:text-red-700" onClick={() => setPicked((xs) => xs.filter((_, j) => j !== i))} aria-label="Remove add-on">✕</button>
          </div>
          <div className="mt-1 grid grid-cols-[64px_1fr] gap-1">
            <Input value={a.qty} onChange={(e) => set(i, { qty: e.target.value })} inputMode="decimal" className="!h-[28px] text-right tabular-nums" aria-label="Add-on qty" />
            {a.addonId ? <Select value={a.productId ?? ""} onChange={(e) => set(i, { productId: e.target.value ? Number(e.target.value) : null })} className="!h-[28px]" aria-label="Goes with">
              <option value="">{defs.find((d) => d.id === a.addonId)?.product ? "Its own item" : "The whole rental"}</option>{items.map((it) => <option key={it.productId} value={it.productId}>{it.name}</option>)}
            </Select> : <Input value={a.price} onChange={(e) => set(i, { price: e.target.value })} inputMode="decimal" placeholder={`Price (${sym})`} className="!h-[28px] text-right tabular-nums" aria-label="Add-on price" />}
          </div>
        </div>
      ))}
      <div className="flex gap-1">
        <Select value={sel} onChange={(e) => setSel(e.target.value)} className="!h-[30px] flex-1" aria-label="Pick an add-on">
          <option value="">Pick an add-on…</option>
          {offer.map((d) => <option key={d.id} value={d.id}>{d.name}{d.product ? ` (with ${d.product})` : ""} — {d.pricing === "free" ? "free" : d.pricing === "flat" ? fmtPlain(d.flatPrice ?? 0, sym) : "per tier"}</option>)}
          {canTypePrice && <option value="custom">Something else (type the price)…</option>}
        </Select>
        <Button type="button" variant="secondary" disabled={!sel} onClick={() => {
          const d = sel === "custom" ? null : defs.find((x) => x.id === Number(sel));
          setPicked((xs) => [...xs, { key: key(), addonId: d?.id ?? null, name: d?.name ?? "", price: "", productId: null, qty: "1" }]);
          setSel("");
        }}>Add</Button>
      </div>
      {!offer.length && defs.length > 0 && <p className="text-[11.5px] text-ink-soft">The add-ons set up go with items not on this rental yet.</p>}
    </div>
  );
}

function CustomerPicker({ value, onChange }: { value: Customer | null; onChange: (c: Customer | null) => void }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Customer[]>([]);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState(""); const [mobile, setMobile] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (value || q.trim().length < 2) return;
    const t = setTimeout(async () => {
      try { const r = await searchCustomersAction(q); setRows(r.filter((c) => !c.isDefault).map((c) => ({ id: c.id, name: c.name, mobile: c.mobile }))); } catch { setRows([]); }
    }, 250);
    return () => clearTimeout(t);
  }, [q, value]);
  const shown = value || q.trim().length < 2 ? [] : rows;
  if (value) return (
    <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2">
      <div><div className="font-medium">{value.name}</div><div className="text-[12px] text-ink-soft"><PhoneText value={value.mobile} /></div></div>
      <button type="button" className="text-[12.5px] text-accent hover:underline" onClick={() => onChange(null)}>Change</button>
    </div>
  );
  if (adding) return (
    <div className="flex flex-col gap-2">
      <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
      <Field label="Mobile" required><PhoneInput defaultValue={mobile} onPhoneChange={setMobile} required /></Field>
      <div className="flex gap-2">
        <Button type="button" variant="secondary" onClick={() => setAdding(false)}>Back</Button>
        <Button type="button" disabled={busy || !name.trim() || !mobile.trim()} onClick={async () => {
          setBusy(true);
          const r = await quickAddCustomerAction({ name, mobile });
          setBusy(false);
          if (r.ok) { onChange({ id: r.data.id, name: name.trim(), mobile: mobile.trim() }); setAdding(false); } else toast(r.error.message, "error");
        }}>Add customer</Button>
      </div>
    </div>
  );
  return (
    <div className="relative flex flex-col gap-1">
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or mobile" aria-label="Find customer" />
      {shown.length > 0 && <ul className="max-h-56 overflow-auto rounded-lg border border-line bg-white">{shown.map((c) => <li key={c.id}><button type="button" onClick={() => { onChange(c); setQ(""); }} className="block w-full px-3 py-1.5 text-left hover:bg-sel"><span className="font-medium">{c.name}</span> <span className="text-[12px] text-ink-soft"><PhoneText value={c.mobile} /></span></button></li>)}</ul>}
      <button type="button" className="self-start text-[12.5px] text-accent hover:underline" onClick={() => { setAdding(true); setName(/^\d+$/.test(q.trim()) ? "" : q); setMobile(/^\d+$/.test(q.trim()) ? q.trim() : ""); }}>+ New customer</button>
    </div>
  );
}

/** Phones: the items for rent as a full-screen list with "+" (docs/24 §4), like a bill's Add items. */
function PhonePicker({ locationId, start, end, excludeRentalId, sym, lines, total, onPick, onLess, onClose }: { locationId: number; start: string; end: string; excludeRentalId: number | null; sym: string; lines: Line[]; total: string | number | null; onPick: (it: RentableItem) => void; onLess: (productId: number) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<RentableItem[] | null>(null);
  useEffect(() => {
    if (!start || !end || !locationId) return;
    let on = true;
    const t = setTimeout(async () => { const r = await searchRentable({ q, locationId, start, end, excludeRentalId }).catch(() => null); if (on) setRows(r?.ok ? r.data : []); }, q ? 250 : 0);
    return () => { on = false; clearTimeout(t); };
  }, [q, locationId, start, end, excludeRentalId]);
  useEffect(() => { const was = document.body.style.overflow; document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = was; }; }, []);
  const count = lines.reduce((a, l) => a + Number(l.qty || 0), 0);
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Items to rent" className="fixed inset-0 z-[130] flex flex-col bg-app text-ink sm:hidden">
      <header className="flex h-14 shrink-0 items-center gap-2 bg-brand px-2 text-white">
        <button type="button" onClick={onClose} aria-label="Back to the rental" className="grid h-10 w-9 place-items-center"><Icon name="back" className="h-6 w-6" /></button>
        <span className="flex-1 text-[18px] font-semibold">Items to rent</span>
      </header>
      <div className="shrink-0 p-3 pb-2.5"><div className="rounded-2xl border border-line bg-white p-2 shadow-[var(--shadow)]"><label className="relative block"><Icon name="search" className="pointer-events-none absolute left-3.5 top-3.5 h-5 w-5 text-ink-soft" />
        <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} enterKeyHint="search" autoComplete="off" placeholder="Name, SKU or barcode" aria-label="Find an item to rent" className="h-12 w-full rounded-xl bg-app pl-11 pr-3 text-[16px] outline-none focus:ring-2 focus:ring-accent/30" /></label></div></div>
      <ul className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 pb-3">
        {!rows && <li className="py-10 text-center text-[14px] text-ink-soft">{start && end ? "Loading…" : "Pick the dates first."}</li>}
        {rows?.length === 0 && <li className="py-10 text-center text-[14px] text-ink-soft">No rentable items match. Set items up in Rental items &amp; rates.</li>}
        {rows?.map((it) => {
          const n = lines.filter((l) => l.productId === it.id).reduce((a, l) => a + Number(l.qty || 0), 0), free = Number(it.free);
          const key = "grid h-11 w-11 place-items-center text-[22px] font-medium text-accent-2 active:bg-brand-soft disabled:opacity-35";
          return (
            <li key={it.id} className={`flex items-center gap-2.5 rounded-xl border bg-white px-3 py-2.5 ${n ? "border-accent" : "border-line"}`}>
              <div className="min-w-0 flex-1">
                <div className="line-clamp-2 text-[15px] font-semibold leading-snug">{it.name}</div>
                <div className="text-[13px] text-ink-soft">{it.rates.map((r) => `${tierName(r)} ${fmt(r.price, sym)}`).join(" · ") || "No rate set"}</div>
                <div className={`text-[12.5px] font-medium ${free > 0 ? "text-ink-soft" : "text-stop"}`}>{free} of {Number(it.total)} free on these dates</div>
              </div>
              {n > 0
                ? <div className="flex h-11 shrink-0 items-center overflow-hidden rounded-[10px] border border-line"><button type="button" className={key} onClick={() => onLess(it.id)} aria-label={`Less ${it.name}`}>−</button><b className="min-w-7 text-center text-[16px] tabular-nums">{n}</b><button type="button" className={key} disabled={n >= free} onClick={() => onPick(it)} aria-label={`More ${it.name}`}>+</button></div>
                : <button type="button" disabled={free <= 0} onClick={() => onPick(it)} aria-label={`Add ${it.name}`} className="grid h-11 w-11 shrink-0 place-items-center rounded-[10px] bg-accent text-white active:bg-accent-2 disabled:opacity-35"><Icon name="plus" className="h-5 w-5" /></button>}
            </li>
          );
        })}
      </ul>
      <footer className="shrink-0 border-t border-line bg-white p-3 pb-[max(.75rem,env(safe-area-inset-bottom))]">
        <button type="button" onClick={onClose} className="flex h-[50px] w-full items-center justify-between rounded-xl bg-accent px-4 text-[16px] font-semibold text-white active:bg-accent-2"><span>{count ? `${count} item${count === 1 ? "" : "s"}${total != null ? ` · ${fmt(total, sym)}` : ""}` : "Nothing added yet"}</span><span>{count ? "Continue" : "Close"}</span></button>
      </footer>
    </div>, document.body);
}

function ItemSearch({ locationId, start, end, excludeRentalId, onPick, sym }: { locationId: number; start: string; end: string; excludeRentalId: number | null; onPick: (it: RentableItem) => void; sym: string }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<RentableItem[]>([]);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open || !start || !end || !locationId) return;
    const t = setTimeout(async () => {
      const r = await searchRentable({ q, locationId, start, end, excludeRentalId });
      setRows(r.ok ? r.data : []);
    }, 200);
    return () => clearTimeout(t);
  }, [q, open, locationId, start, end, excludeRentalId]);
  useEffect(() => { const h = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node) && !(e.target as Element).closest?.("[data-country-list]")) setOpen(false); }; document.addEventListener("mousedown", h); return () => document.removeEventListener("mousedown", h); }, []);
  return (
    <div ref={box} className="relative">
      <Input value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} placeholder="Search rentable items (F3)" data-hotkey="search" aria-label="Search rentable items" />
      {open && <ul className="absolute z-20 mt-1 max-h-80 w-full overflow-auto rounded-lg border border-line bg-white shadow-[var(--shadow)]">
        {rows.length === 0 && <li className="px-3 py-3 text-[13px] text-ink-soft">No rentable items match. Set items up in Rental items & rates.</li>}
        {rows.map((it) => (
          <li key={it.id}><button type="button" onClick={() => { onPick(it); setOpen(false); setQ(""); }} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-sel">
            <span className="flex-1"><span className="font-medium">{it.name}</span> <span className="text-[11.5px] text-ink-soft">{it.rates.map((r) => `${tierName(r).toLowerCase()} ${fmt(r.price, sym)}`).join(" · ")}</span></span>
            <Badge tone={Number(it.free) > 0 ? "green" : "red"}>{Number(it.free)} / {Number(it.total)} free</Badge>
          </button></li>
        ))}
      </ul>}
    </div>
  );
}
