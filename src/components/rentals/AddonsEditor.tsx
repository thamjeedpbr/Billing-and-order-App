"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveRentalAddonDef } from "@/app/(app)/rentals/actions";
import type { AddonRow } from "@/lib/services/rental-queries";
import { Badge, Button, Checkbox, EmptyState, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { AsyncSelect } from "@/components/ui/AsyncSelect";
import type { LookupOption } from "@/lib/lookups";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";

const TIERS = [["hour", "Hour"], ["half_day", "Half day"], ["day", "Day"], ["week", "Week"], ["fortnight", "Fortnight"], ["month", "Month"]] as const;

export function AddonsEditor({ addons, sym }: { addons: AddonRow[]; sym: string }) {
  const [edit, setEdit] = useState<AddonRow | "new" | null>(null);
  const router = useRouter();
  const price = (a: AddonRow) => a.pricing === "free" ? "Free" : a.pricing === "flat" ? `${fmt(a.flatPrice ?? 0, sym)} per rental` : TIERS.filter(([t]) => a.tierPrices[t] != null).map(([t, l]) => `${l} ${fmt(a.tierPrices[t]!, sym)}`).join(" · ");
  return (<>
    <div className="mb-2 flex justify-end max-sm:[&>button]:!h-12 max-sm:[&>button]:w-full max-sm:[&>button]:!rounded-xl"><Button variant="primary" onClick={() => setEdit("new")} hotkey="F2" data-hotkey="new">New add-on</Button></div>
    {!addons.length ? <EmptyState title="No add-ons yet" hint="Add the extras you hand out with rentals." /> : (
      <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
        <table className="dt">
          <thead><tr><th>Add-on</th><th>Goes with</th><th>Price</th><th>Status</th><th className="w-20" /></tr></thead>
          <tbody>{addons.map((a) => (
            <tr key={a.id}>
              <td><div className="font-medium">{a.name}</div>{a.description && <div className="text-[11.5px] text-ink-soft">{a.description}</div>}</td>
              <td className="text-[12.5px]">{a.product ?? <span className="text-ink-soft">any rental</span>}</td>
              <td className="text-[12.5px]">{price(a)}</td>
              <td>{a.isActive ? <Badge tone="green">active</Badge> : <Badge tone="neutral">off</Badge>}</td>
              <td><Button variant="secondary" className="!h-[30px]" onClick={() => setEdit(a)}>Edit</Button></td>
            </tr>))}</tbody>
        </table>
      </div>
    )}
    {edit && <AddonModal a={edit === "new" ? null : edit} sym={sym} onClose={() => setEdit(null)} onDone={() => { setEdit(null); router.refresh(); }} />}
  </>);
}

function AddonModal({ a, sym, onClose, onDone }: { a: AddonRow | null; sym: string; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(a?.name ?? ""); const [description, setDescription] = useState(a?.description ?? "");
  // rentable products are searched on the server (lookups.ts rentalProducts): a fleet can be large
  const [product, setProduct] = useState<LookupOption | null>(a?.productId != null ? { id: a.productId, label: a.product ?? `Product #${a.productId}` } : null);
  const productId: number | "" = product?.id ?? "";
  const [pricing, setPricing] = useState<"free" | "flat" | "tier">((a?.pricing as "free" | "flat" | "tier") ?? "flat");
  const [flat, setFlat] = useState(a?.flatPrice ? String(Number(a.flatPrice)) : "");
  const [tiers, setTiers] = useState<Record<string, string>>(Object.fromEntries(TIERS.map(([t]) => [t, a?.tierPrices[t] != null ? String(a.tierPrices[t]) : ""])));
  const [active, setActive] = useState(a?.isActive ?? true);
  const [pending, start] = useTransition();
  return (
    <Modal title={a ? `Edit ${a.name}` : "New add-on"} onClose={onClose} width="w-[520px]">
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); start(async () => {
        const r = await saveRentalAddonDef({ id: a?.id ?? null, productId: productId === "" ? null : productId, name, description, pricing, flatPrice: flat === "" ? null : flat, tierPrices: Object.fromEntries(TIERS.map(([t]) => [t, tiers[t] === "" ? null : tiers[t]])), sortOrder: a?.sortOrder ?? 0, isActive: active });
        if (r.ok) { toast("Add-on saved"); onDone(); } else toast(r.error.message, "error");
      }); }}>
        <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} required autoFocus /></Field>
        <Field label="Description"><Input value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Goes with"><AsyncSelect source="rentalProducts" value={product} onChange={setProduct} placeholder="Any rental" searchPlaceholder="Rentable item name or SKU" emptyText="No rentable item" /></Field>
          <Field label="Price"><Select value={pricing} onChange={(e) => setPricing(e.target.value as typeof pricing)}><option value="free">Free</option><option value="flat">Flat, per rental</option><option value="tier">Per tier</option></Select></Field>
        </div>
        {pricing === "flat" && <Field label={`Flat price (${sym})`} required><Input value={flat} onChange={(e) => setFlat(e.target.value)} inputMode="decimal" /></Field>}
        {pricing === "tier" && <div className="grid grid-cols-3 gap-2">{TIERS.map(([t, l]) => <Field key={t} label={`${l} (${sym})`}><Input value={tiers[t]} onChange={(e) => setTiers({ ...tiers, [t]: e.target.value })} inputMode="decimal" placeholder="—" /></Field>)}</div>}
        {pricing === "tier" && <p className="text-[12px] text-ink-soft">The rental pays the price of its longest tier (a 9-day rental = 1 week + 2 days → the week price), else your smallest tier.</p>}
        <Checkbox label="Active" checked={active} onChange={(e) => setActive(e.target.checked)} />
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button></div>
      </form>
    </Modal>
  );
}
