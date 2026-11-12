"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { restoreRentalUnit, saveRentalRates } from "@/app/(app)/rentals/actions";
import type { RateItem } from "@/lib/services/rental-queries";
import { Badge, Button, Checkbox, EmptyState, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";

const TIERS = [["hour", "Hour"], ["half_day", "Half day (12 h)"], ["day", "Day"], ["week", "Week"], ["fortnight", "Fortnight (15 d)"], ["month", "Month (30 d)"]] as const;

/** Rental items & rates: rentable products with their tiers; a modal makes a product rentable and sets its rates. */
export function RatesEditor({ items, sym }: { items: RateItem[]; sym: string }) {
  const [edit, setEdit] = useState<RateItem | null>(null);
  const router = useRouter();
  const [pending, start] = useTransition();
  if (!items.length) return <EmptyState title="No products found" hint="Search for a product to set it up for rent." />;
  return (<>
    <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
      <table className="dt">
        <thead><tr><th>Product</th><th>Kind</th><th>Rates</th><th className="num">Deposit</th><th className="num">Units in fleet</th><th className="w-24" /></tr></thead>
        <tbody>{items.map((p) => (
          <tr key={p.id}>
            <td><div className="font-medium">{p.name}</div><div className="font-mono text-[11px] text-ink-soft">{p.sku}</div>
              {p.damaged.map((d) => <div key={d.id} className="mt-1 flex items-center gap-2 text-[11.5px]"><Badge tone="red">{d.status.replace("_", " ")}</Badge><span className="font-mono">{d.serial}</span><button type="button" disabled={pending} className="text-accent hover:underline" onClick={() => start(async () => { const r = await restoreRentalUnit({ id: d.id }); if (r.ok) { toast(`${d.serial} back in service`); router.refresh(); } else toast(r.error.message, "error"); })}>Back in service</button></div>)}
            </td>
            <td>{p.isRentable ? <Badge tone="blue">{p.tracking === "unit" ? "by unit" : "bulk"}</Badge> : <span className="text-[12px] text-ink-soft">not for rent</span>}</td>
            <td className="text-[12.5px]">{Object.keys(p.rates).length ? TIERS.filter(([t]) => p.rates[t]).map(([t, l]) => `${l.split(" (")[0]} ${fmt(p.rates[t]!.price, sym)}`).join(" · ") : "—"}</td>
            <td className="num">{p.deposit ? fmt(p.deposit, sym) : "—"}</td>
            <td className="num">{p.tracking === "unit" && p.isRentable ? p.units : "—"}</td>
            <td><Button variant="secondary" className="!h-[30px]" onClick={() => setEdit(p)}>{p.isRentable ? "Edit" : "Rent it"}</Button></td>
          </tr>))}</tbody>
      </table>
    </div>
    {edit && <RateModal p={edit} sym={sym} onClose={() => setEdit(null)} onDone={() => { setEdit(null); router.refresh(); }} />}
  </>);
}

function RateModal({ p, sym, onClose, onDone }: { p: RateItem; sym: string; onClose: () => void; onDone: () => void }) {
  const [rentable, setRentable] = useState(true);
  const [tracking, setTracking] = useState<"unit" | "bulk">(p.isRentable ? p.tracking : p.serialised ? "unit" : "bulk");
  const [deposit, setDeposit] = useState(p.deposit ? String(Number(p.deposit)) : "");
  const [rates, setRates] = useState<Record<string, { price: string; ins: string }>>(Object.fromEntries(TIERS.map(([t]) => [t, { price: p.rates[t] ? String(Number(p.rates[t]!.price)) : "", ins: p.rates[t]?.insurancePrice ? String(Number(p.rates[t]!.insurancePrice)) : "" }])));
  const [pending, start] = useTransition();
  return (
    <Modal title={`Rental — ${p.name}`} onClose={onClose} width="w-[560px]">
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); start(async () => {
        const r = await saveRentalRates({ productId: p.id, isRentable: rentable, tracking, deposit: deposit === "" ? null : deposit, rates: TIERS.map(([t]) => ({ tier: t, price: rates[t]!.price === "" ? null : rates[t]!.price, insurancePrice: rates[t]!.ins === "" ? null : rates[t]!.ins })) });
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
          ))}</tbody>
        </table>
        <p className="text-[12px] text-ink-soft">Leave a tier blank to not offer it. The cheapest mix of tiers is charged (e.g. 9 days = 1 week + 2 days).</p>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button></div>
      </form>
    </Modal>
  );
}
