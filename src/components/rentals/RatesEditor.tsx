"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { restoreRentalUnit, saveRentalRates } from "@/app/(app)/rentals/actions";
import type { RateItem, TaxOption } from "@/lib/services/rental-queries";
import { Badge, Button, Checkbox, EmptyState, Field, Input, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";

const TIERS = [["hour", "Hour"], ["half_day", "Half day (12 h)"], ["day", "Day"], ["week", "Week"], ["fortnight", "Fortnight (15 d)"], ["month", "Month (30 d)"]] as const;

/** Rental items & rates: rentable products with their tiers; a modal makes a product rentable and sets its rates. */
const blockName = (h: number) => (h % 24 === 0 ? `${h / 24} day block` : `${h} h block`);

export function RatesEditor({ initial, loadMore, sym, taxes = [] }: { initial: Page<RateItem>; loadMore: (page: number) => Promise<{ rows: RateItem[]; total: number }>; sym: string; taxes?: TaxOption[] }) {
  const [edit, setEdit] = useState<RateItem | null>(null);
  const router = useRouter();
  const [pending, start] = useTransition();
  const columns: Col<RateItem>[] = [
    { key: "name", label: "Product", render: (p) => <>
      <div className="font-medium">{p.name}</div><div className="font-mono text-[11px] text-ink-soft">{p.sku}</div>
      {p.damaged.map((d) => <div key={d.id} className="mt-1 flex items-center gap-2 text-[11.5px]"><Badge tone="red">{d.status.replace("_", " ")}</Badge><span className="font-mono">{d.serial}</span><button type="button" disabled={pending} className="text-accent hover:underline" onClick={() => start(async () => { const r = await restoreRentalUnit({ id: d.id }); if (r.ok) { toast(`${d.serial} back in service`); router.refresh(); } else toast(r.error.message, "error"); })}>Back in service</button></div>)}
    </> },
    { key: "state", label: "Kind", render: (p) => (p.isRentable ? <Badge tone="blue">{p.tracking === "unit" ? "by unit" : "bulk"}</Badge> : <span className="text-[12px] text-ink-soft">not for rent</span>) },
    { key: "rates", label: "Rates", className: "text-[12.5px]", render: (p) => <>
      {Object.keys(p.rates).length || p.custom.length ? [...TIERS.filter(([t]) => p.rates[t]).map(([t, l]) => `${l.split(" (")[0]} ${fmt(p.rates[t]!.price, sym)}`), ...p.custom.map((c) => `${blockName(c.hours)} ${fmt(c.price, sym)}`)].join(" · ") : "—"}
      {p.isRentable && p.rentTaxCategoryId && <div className="text-[11px] text-ink-soft">Rental tax: {taxes.find((x) => x.id === p.rentTaxCategoryId)?.name ?? "set"}{p.rentTaxInclusive ? " (in the rate)" : " (added on top)"}</div>}
      {p.isRentable && !p.rentTaxCategoryId && !p.rentTaxInclusive && <div className="text-[11px] text-ink-soft">Tax added on top of the rate</div>}
    </> },
    { key: "deposit", label: "Deposit", align: "right", card: (p) => (p.deposit ? `Deposit ${fmt(p.deposit, sym)}` : ""), render: (p) => (p.deposit ? fmt(p.deposit, sym) : "—") },
    { key: "units", label: "Units in fleet", align: "right", card: (p) => (p.tracking === "unit" && p.isRentable ? `${p.units} unit${Number(p.units) === 1 ? "" : "s"}` : ""), render: (p) => (p.tracking === "unit" && p.isRentable ? p.units : "—") },
    { key: "act", label: "", className: "w-24", render: (p) => <Button variant="secondary" className="!h-[30px]" onClick={() => setEdit(p)}>{p.isRentable ? "Edit" : "Rent it"}</Button> },
  ];
  return (<>
    <InfiniteTable columns={columns} initial={initial} loadMore={loadMore} rowKey={(p) => p.id}
      empty={<EmptyState title="No products found" hint="Search for a product to set it up for rent." />} />
    {edit && <RateModal p={edit} sym={sym} taxes={taxes} onClose={() => setEdit(null)} onDone={() => { setEdit(null); router.refresh(); }} />}
  </>);
}

function RateModal({ p, sym, taxes, onClose, onDone }: { p: RateItem; sym: string; taxes: TaxOption[]; onClose: () => void; onDone: () => void }) {
  const [rentable, setRentable] = useState(true);
  const [tracking, setTracking] = useState<"unit" | "bulk">(p.isRentable ? p.tracking : p.serialised ? "unit" : "bulk");
  const [deposit, setDeposit] = useState(p.deposit ? String(Number(p.deposit)) : "");
  const [rates, setRates] = useState<Record<string, { price: string; ins: string }>>(Object.fromEntries(TIERS.map(([t]) => [t, { price: p.rates[t] ? String(Number(p.rates[t]!.price)) : "", ins: p.rates[t]?.insurancePrice ? String(Number(p.rates[t]!.insurancePrice)) : "" }])));
  // custom tiers: any length in hours (e.g. a 6-hour block), side by side with the standard ones
  const [custom, setCustom] = useState(p.custom.map((c) => ({ hours: String(c.hours), price: String(Number(c.price)), ins: c.insurancePrice ? String(Number(c.insurancePrice)) : "" })));
  const [taxId, setTaxId] = useState<string>(p.rentTaxCategoryId ? String(p.rentTaxCategoryId) : "");
  const [inclusive, setInclusive] = useState(p.rentTaxInclusive);
  const [terms, setTerms] = useState(p.insuranceTerms ?? "");
  const [pending, start] = useTransition();
  const ownTax = taxes.find((x) => x.id === p.taxCategoryId)?.name;
  const setC = (i: number, patch: Partial<(typeof custom)[number]>) => setCustom((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <Modal title={`Rental — ${p.name}`} onClose={onClose} width="w-[600px]">
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); start(async () => {
        const r = await saveRentalRates({
          productId: p.id, isRentable: rentable, tracking, deposit: deposit === "" ? null : deposit,
          rates: [
            ...TIERS.map(([t]) => ({ tier: t, hours: null, price: rates[t]!.price === "" ? null : rates[t]!.price, insurancePrice: rates[t]!.ins === "" ? null : rates[t]!.ins })),
            ...custom.filter((c) => c.price !== "").map((c) => ({ tier: "custom" as const, hours: c.hours === "" ? null : c.hours, price: c.price, insurancePrice: c.ins === "" ? null : c.ins })),
          ],
          rentTaxCategoryId: taxId === "" ? null : Number(taxId), rentTaxInclusive: inclusive, insuranceTerms: terms.trim() || null,
        });
        if (r.ok) { toast("Rental rates saved"); onDone(); } else toast(r.error.message, "error");
      }); }}>
        <Checkbox label="Available for rent" checked={rentable} onChange={(e) => setRentable(e.target.checked)} />
        <div className="grid grid-cols-2 gap-2">
          <Field label="Kind" hint={p.serialised ? undefined : "By unit needs serial numbers on the product"}><Select value={tracking} onChange={(e) => setTracking(e.target.value as "unit" | "bulk")}><option value="unit" disabled={!p.serialised}>By unit (serial numbers)</option><option value="bulk">Bulk (a quantity)</option></Select></Field>
          <Field label={`Default deposit per item (${sym})`}><Input inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value)} placeholder="0" /></Field>
        </div>
        <table className="dt">
          <thead><tr><th>Tier</th><th className="num">Rent ({sym})</th><th className="num">Insurance ({sym})</th></tr></thead>
          <tbody>{TIERS.map(([t, label]) => (
            <tr key={t}><td>{label}</td>
              <td><Input inputMode="decimal" value={rates[t]!.price} onChange={(e) => setRates({ ...rates, [t]: { ...rates[t]!, price: e.target.value } })} className="!h-[30px] text-right tabular-nums" placeholder="—" /></td>
              <td><Input inputMode="decimal" value={rates[t]!.ins} onChange={(e) => setRates({ ...rates, [t]: { ...rates[t]!, ins: e.target.value } })} className="!h-[30px] text-right tabular-nums" placeholder="—" /></td></tr>
          ))}
          {custom.map((c, i) => (
            <tr key={`c${i}`}><td><div className="flex items-center gap-1"><Input inputMode="numeric" value={c.hours} onChange={(e) => setC(i, { hours: e.target.value })} className="!h-[30px] w-16 text-right tabular-nums" aria-label="Custom tier hours" placeholder="6" /><span className="text-[12px] text-ink-soft">h block</span>
              <button type="button" className="ml-auto rounded px-1 text-ink-soft hover:bg-red-50 hover:text-red-700" onClick={() => setCustom((xs) => xs.filter((_, j) => j !== i))} aria-label="Remove custom tier">✕</button></div></td>
              <td><Input inputMode="decimal" value={c.price} onChange={(e) => setC(i, { price: e.target.value })} className="!h-[30px] text-right tabular-nums" placeholder="—" aria-label="Custom tier rent" /></td>
              <td><Input inputMode="decimal" value={c.ins} onChange={(e) => setC(i, { ins: e.target.value })} className="!h-[30px] text-right tabular-nums" placeholder="—" aria-label="Custom tier insurance" /></td></tr>
          ))}</tbody>
        </table>
        <button type="button" className="self-start text-[12.5px] text-accent hover:underline" onClick={() => setCustom((xs) => [...xs, { hours: "", price: "", ins: "" }])}>+ Custom tier (any length in hours)</button>
        <p className="text-[12px] text-ink-soft">Leave a tier blank to not offer it. The cheapest mix of tiers is charged (e.g. 9 days = 1 week + 2 days; with a 6 h block, 30 h = 1 day + one block).</p>
        <div className="grid grid-cols-[1fr_auto] items-end gap-2">
          <Field label="Rental tax" hint={`Blank = the product's own tax${ownTax ? ` (${ownTax})` : ""}`}>
            <Select value={taxId} onChange={(e) => setTaxId(e.target.value)}><option value="">Same as the product</option>{taxes.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>
          </Field>
          <div className="pb-2"><Checkbox label="Rates include tax" checked={inclusive} onChange={(e) => setInclusive(e.target.checked)} /></div>
        </div>
        <Field label="Insurance terms for this item" hint="Printed on the agreement when insurance is taken; blank = the shop's terms (Settings › Rental)"><Textarea rows={2} value={terms} onChange={(e) => setTerms(e.target.value)} /></Field>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button></div>
      </form>
    </Modal>
  );
}
