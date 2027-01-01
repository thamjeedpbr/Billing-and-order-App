"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { addRentalAddon, removeRentalAddon } from "@/app/(app)/rentals/actions";
import { Badge, Button, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt, fmtPlain } from "@/components/documents/money";

type Line = { id: number; name: string; pricing: string; productId: number | null; unitPrice: string; qty: string; amount: string; qtyReturned: string | null; returnCondition: string | null; charge: string };
type Def = { id: number; name: string; productId: number | null; product: string | null; pricing: string; flatPrice: string | null; tierPrices: Record<string, number> };

/** Add-ons on a rental: the list (with the return checklist result) and Add / Remove while it can still change. */
export function RentalAddonsCard({ rentalId, lines, defs, items, editable, canTypePrice, sym }: { rentalId: number; lines: Line[]; defs: Def[]; items: Array<{ productId: number; name: string }>; editable: boolean; canTypePrice: boolean; sym: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const onRental = new Set(items.map((i) => i.productId));
  const offer = defs.filter((d) => !d.productId || onRental.has(d.productId));
  const [addonId, setAddonId] = useState<number | "custom">(offer[0]?.id ?? "custom");
  const [qty, setQty] = useState("1"); const [name, setName] = useState(""); const [price, setPrice] = useState(""); const [productId, setProductId] = useState<number | "">("");
  if (!lines.length && !editable) return null;
  const submit = () => start(async () => {
    const res = await addRentalAddon({ id: rentalId, addonId: addonId === "custom" ? null : addonId, name: addonId === "custom" ? name : null, price: addonId === "custom" ? price : null, productId: productId === "" ? null : productId, qty });
    if (res.ok) { toast("Add-on added"); setOpen(false); router.refresh(); } else toast(res.error.message, "error");
  });
  return (
    <div className="rounded-md border border-line bg-white shadow-[var(--shadow)]">
      <div className="flex h-9 items-center justify-between border-b border-line-soft px-3"><span className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Add-ons</span>
        {editable && <button type="button" className="text-[12px] font-semibold text-accent hover:underline" onClick={() => setOpen(true)}>+ Add</button>}</div>
      {lines.length ? <ul className="divide-y divide-line-soft text-[13px]">{lines.map((a) => (
        <li key={a.id} className="flex items-center gap-2 px-3 py-1.5">
          <span className="flex-1">{a.name}{Number(a.qty) !== 1 && <span className="text-ink-soft"> × {Number(a.qty)}</span>}
            {a.returnCondition && a.returnCondition !== "good" && <Badge tone="red">{a.returnCondition}{a.qtyReturned != null ? ` · ${Number(a.qtyReturned)} back` : ""}</Badge>}</span>
          <span className="tabular-nums">{Number(a.amount) ? fmt(a.amount, sym) : "free"}{Number(a.charge) > 0 && <span className="text-accent-2"> +{fmt(a.charge, sym)}</span>}</span>
          {editable && !a.returnCondition && <button type="button" disabled={pending} className="text-[12px] text-red-700 hover:underline" onClick={() => start(async () => { const r = await removeRentalAddon({ id: rentalId, addonLineId: a.id }); if (r.ok) router.refresh(); else toast(r.error.message, "error"); })}>remove</button>}
        </li>))}</ul> : <p className="px-3 py-2 text-[12.5px] text-ink-soft">No add-ons. Lens, tripod, charger, delivery helper…</p>}
      {open && <Modal title="Add an add-on" onClose={() => setOpen(false)}>
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <Field label="Add-on"><Select value={addonId} onChange={(e) => setAddonId(e.target.value === "custom" ? "custom" : Number(e.target.value))}>
            {offer.map((d) => <option key={d.id} value={d.id}>{d.name}{d.product ? ` (with ${d.product})` : ""} — {d.pricing === "free" ? "free" : d.pricing === "flat" ? fmtPlain(d.flatPrice ?? 0, sym) : "per tier"}</option>)}
            {canTypePrice && <option value="custom">Something else (type the price)…</option>}
          </Select></Field>
          {addonId === "custom" && <div className="grid grid-cols-2 gap-2"><Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} /></Field><Field label={`Price (${sym})`} required><Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" /></Field></div>}
          <div className="grid grid-cols-2 gap-2">
            <Field label="Qty"><Input value={qty} onChange={(e) => setQty(e.target.value)} inputMode="decimal" /></Field>
            <Field label="Goes with"><Select value={productId} onChange={(e) => setProductId(e.target.value ? Number(e.target.value) : "")}><option value="">{addonId !== "custom" && offer.find((d) => d.id === addonId)?.product ? "Its own item" : "The whole rental"}</option>{items.map((i) => <option key={i.productId} value={i.productId}>{i.name}</option>)}</Select></Field>
          </div>
          <p className="text-[12px] text-ink-soft">Per-tier add-ons are priced on the longest tier of the item (e.g. a week) and follow when the dates change.</p>
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setOpen(false)}>Back</Button><Button type="submit" disabled={pending || (addonId !== "custom" && !offer.length)}>{pending ? "Saving…" : "Add"}</Button></div>
        </form>
      </Modal>}
    </div>
  );
}
