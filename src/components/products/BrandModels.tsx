"use client";
import { useMemo, useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { addBrandAction, addModelAction, deleteModelAction, renameModelAction } from "@/app/(app)/products/brands/actions";
import { Button, EmptyState, Input } from "@/components/ui";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { DeleteButton } from "@/components/crud/DeleteButton";
import { toast } from "@/components/ui/toast";
import type { BrandWithModels } from "@/lib/services/brand-models";

const PATH = "/products/brands";

/**
 * Products › Brands and models: the brands on the left, the picked brand's models on the right (under it on a phone).
 * One list for products and repairs, the same in every branch. Without product.brands.manage it is read-only.
 */
export function BrandModels({ brands, canEdit, focusNew = false }: { brands: BrandWithModels[]; canEdit: boolean; focusNew?: boolean }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const [q, setQ] = useState(""); const [picked, setPicked] = useState<number | null>(null);
  const [brand, setBrand] = useState(""); const [model, setModel] = useState("");
  const [edit, setEdit] = useState<{ id: number; name: string } | null>(null);
  const [gone, setGone] = useState<{ id: number; name: string } | null>(null);
  const shown = useMemo(() => { const w = q.trim().toLowerCase(); return w ? brands.filter((b) => b.name.toLowerCase().includes(w) || b.models.some((m) => m.name.toLowerCase().includes(w))) : brands; }, [brands, q]);
  const on = shown.find((b) => b.id === picked) ?? shown[0];

  const run = <T,>(fn: () => Promise<{ ok: true; data: T } | { ok: false; error: { message: string; fieldErrors?: Record<string, string[]> } }>, done: (d: T) => void) => start(async () => {
    const r = await fn();
    if (!r.ok) { toast(Object.values(r.error.fieldErrors ?? {})[0]?.[0] ?? r.error.message, "error"); return; }
    done(r.data); router.refresh();
  });
  const addBrand = (e: FormEvent) => { e.preventDefault(); if (!brand.trim()) return; run(() => addBrandAction({ name: brand }), (b) => { setBrand(""); setQ(""); setPicked(b.id); toast(b.added ? `${b.name} added` : `${b.name} is already in the list`); }); };
  const addModel = (e: FormEvent) => { e.preventDefault(); if (!on || !model.trim()) return; run(() => addModelAction({ brandId: on.id, name: model }), (m) => { setModel(""); toast(m.added ? `${m.name} added` : `${m.name} is already in the list`); }); };
  const rename = (e: FormEvent) => { e.preventDefault(); if (!edit?.name.trim()) return; run(() => renameModelAction(edit), () => { setEdit(null); toast("Saved"); }); };

  return (
    <>
      <div className="grid overflow-hidden rounded-md border border-line bg-white shadow-[var(--shadow)] md:grid-cols-[280px_minmax(0,1fr)]">
        <div className="flex flex-col gap-2 p-3">
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a brand or model" aria-label="Find a brand or model" data-hotkey="search" />
          <div className="flex max-h-[60vh] flex-col overflow-auto max-md:max-h-[34vh]">
            {shown.map((b) => (
              <button key={b.id} type="button" aria-pressed={b.id === on?.id} onClick={() => { setPicked(b.id); setEdit(null); }}
                className={`flex min-h-10 shrink-0 items-center gap-2 rounded-md px-2.5 text-left text-[14px] ${b.id === on?.id ? "bg-brand-soft font-semibold text-accent-2" : "text-ink hover:bg-sel"}`}>
                <span className="min-w-0 flex-1 truncate">{b.name}</span><span className="text-[12.5px] font-normal text-ink-soft">{b.models.length} model{b.models.length === 1 ? "" : "s"}</span>
              </button>
            ))}
            {!shown.length && <p className="p-2 text-[13px] text-ink-soft">{q ? "No brand or model like that" : "No brands yet"}</p>}
          </div>
          {canEdit && <form onSubmit={addBrand} className="flex gap-2"><Input value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="New brand" aria-label="New brand" maxLength={80} autoFocus={focusNew} data-hotkey="new" onClick={(e) => e.currentTarget.focus()} /><Button type="submit" variant="secondary" disabled={pending || !brand.trim()}>Add</Button></form>}
        </div>
        <div className="flex min-w-0 flex-col gap-3 border-t border-line-soft p-3 md:border-l md:border-t-0">
          {!on ? <EmptyState title="Add a brand first, then its models" /> : <>
            <div className="flex items-center gap-1"><h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold">{on.name} models</h2>
              {canEdit && <><Link href={`${PATH}?edit=${on.id}`} className="rounded-md px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel">Edit brand</Link><DeleteButton cfgKey="brands" id={on.id} path={PATH} label={on.name} /></>}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {on.models.map((m) => edit?.id === m.id ? (
                <form key={m.id} onSubmit={rename} className="flex flex-wrap items-center gap-1.5 rounded-lg bg-brand-soft p-1.5">
                  <Input value={edit.name} onChange={(e) => setEdit({ id: m.id, name: e.target.value })} aria-label={`Rename ${m.name}`} maxLength={120} autoFocus className="!w-48" />
                  <Button type="submit" disabled={pending || !edit.name.trim()}>Save</Button>
                  <Button type="button" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button>
                  <button type="button" onClick={() => setGone(m)} className="rounded-md px-2 py-1 text-[12px] font-semibold text-red-700 hover:bg-red-50">Delete</button>
                </form>
              ) : canEdit ? <button key={m.id} type="button" title="Rename or delete" onClick={() => setEdit({ id: m.id, name: m.name })} className="min-h-[34px] rounded-lg border border-line bg-white px-3 text-[14px] hover:border-accent max-sm:min-h-11">{m.name}</button>
                : <span key={m.id} className="flex min-h-[34px] items-center rounded-lg border border-line bg-white px-3 text-[14px]">{m.name}</span>)}
              {!on.models.length && <p className="text-[13px] text-ink-soft">No models yet</p>}
            </div>
            {canEdit && <form onSubmit={addModel} className="flex max-w-md gap-2"><Input value={model} onChange={(e) => setModel(e.target.value)} placeholder={`New ${on.name} model`} aria-label={`New ${on.name} model`} maxLength={120} /><Button type="submit" variant="secondary" disabled={pending || !model.trim()}>Add</Button></form>}
            {canEdit && on.models.length > 0 && <p className="text-[12.5px] text-ink-soft">Tap a model to rename or delete it. Jobs already saved keep the name they have.</p>}
          </>}
        </div>
      </div>
      <ConfirmDialog open={!!gone} title="Delete this model?" message={gone ? `${gone.name} leaves the list. Jobs already saved keep it.` : ""} pending={pending} onCancel={() => setGone(null)}
        onConfirm={() => gone && run(() => deleteModelAction({ id: gone.id }), () => { toast(`${gone.name} deleted`); setGone(null); setEdit(null); })} />
    </>
  );
}
