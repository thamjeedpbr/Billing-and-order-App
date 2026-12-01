"use client";
import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Alert, Badge, Button, Checkbox, EmptyState, Input, SearchBox } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import type { ScaleItem } from "@/lib/scales/items";
import { editScaleItemAction, fillScaleCodesAction, searchScaleCandidatesAction, setOnScaleAction } from "@/app/(app)/scales/actions";

type Missing = { variationId: number; productId: number; name: string; sku: string };
const money = (v: string, sym: string) => `${sym}${Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** docs/35 — the scale item list: code and use-by days edited in place, items added / taken off, codes filled in. */
export function ScaleItemsTable({ items, missing, q, onlyMissing, canEdit, sym }: { items: ScaleItem[]; missing: Missing[]; q: string; onlyMissing: boolean; canEdit: boolean; sym: string }) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [busy, start] = useTransition();
  const [edit, setEdit] = useState<{ variationId: number; plu: string; shelf: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());

  const save = () => edit && start(async () => {
    setErr(null);
    const r = await editScaleItemAction({ variationId: edit.variationId, plu: edit.plu, shelfDays: edit.shelf });
    if (!r.ok) { setErr(r.error.fieldErrors?.plu?.[0] ?? r.error.fieldErrors?.shelfDays?.[0] ?? r.error.message); return; }
    setEdit(null); toast("Saved — send the scales the change"); router.refresh();
  });
  const takeOff = async (productIds: number[], label: string) => {
    if (!(await ask({ title: `Take ${label} off the scales?`, message: "They stop going to the scales. Their scale codes are kept, so putting them back gives the same codes. The next send to a scale with a delete line removes them from it.", confirmLabel: "Take off the scales" }))) return;
    start(async () => { const r = await setOnScaleAction({ productIds, on: false }); if (!r.ok) { toast(r.error.message, "error"); return; } setPicked(new Set()); toast("Taken off the scales"); router.refresh(); });
  };
  const fill = () => start(async () => { const r = await fillScaleCodesAction({}); if (!r.ok) { toast(r.error.message, "error"); return; } toast(`${r.data.coded} code${r.data.coded === 1 ? "" : "s"} given`); router.refresh(); });

  const rows = onlyMissing ? [] : items;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox defaultValue={q} placeholder="Name, scale code, SKU or category" hidden={{ show: onlyMissing ? "missing" : undefined }} />
        {canEdit && <Button type="button" onClick={() => setAdding(true)} hotkey="F2">Add items</Button>}
        {canEdit && picked.size > 0 && <Button type="button" variant="secondary" disabled={busy} onClick={() => takeOff([...picked], `${picked.size} item${picked.size === 1 ? "" : "s"}`)}>Take {picked.size} off the scales</Button>}
        {onlyMissing && <Link href="/scales/items" className="text-[13px] text-accent">Show every item</Link>}
      </div>

      {missing.length > 0 && (
        <Alert tone="info">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span><b>{missing.length}</b> item{missing.length === 1 ? " is" : "s are"} on the scales without a scale code, so {missing.length === 1 ? "it" : "they"} can&apos;t go to a scale yet: {missing.slice(0, 6).map((m) => m.name).join(", ")}{missing.length > 6 ? "…" : ""}</span>
            {canEdit && <Button type="button" variant="secondary" disabled={busy} onClick={fill}>Give them codes</Button>}
          </div>
        </Alert>
      )}

      {!rows.length ? (onlyMissing ? null : <EmptyState title={q ? "No scale item matches" : "No items on the scales yet"} hint="Add the fresh items weighed on the label scales — vegetables, fruit, meat, fish. Each gets a scale code staff press on the scale." action={canEdit && !q ? <Button type="button" onClick={() => setAdding(true)}>Add items</Button> : undefined} />) : (
        <div className="overflow-x-auto rounded-[10px] border border-line bg-white">
          <table className="dt">
            <thead><tr>{canEdit && <th className="w-8" />}<th className="num">Scale code</th><th>Item</th><th>Category</th><th>Sold</th><th className="num">Price</th><th className="num">Use by (days)</th><th className="num">Tare</th><th /></tr></thead>
            <tbody>{rows.map((i) => {
              const editing = edit?.variationId === i.variationId;
              return (
                <tr key={i.variationId}>
                  {canEdit && <td><input type="checkbox" aria-label={`Pick ${i.name}`} checked={picked.has(i.productId)} onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(i.productId); else n.delete(i.productId); return n; })} /></td>}
                  <td className="num font-mono font-semibold">{editing ? <Input autoFocus className="!w-24 text-right" inputMode="numeric" value={edit.plu} onChange={(e) => setEdit({ ...edit, plu: e.target.value.replace(/\D/g, "").slice(0, 7) })} onKeyDown={(e) => { if (e.key === "Enter") save(); }} /> : i.plu}</td>
                  <td><Link href={`/products/${i.productId}`} className="font-semibold hover:underline">{i.name}</Link><div className="text-[11.5px] text-ink-soft">{i.sku}</div></td>
                  <td className="text-ink-soft">{i.category ?? "—"}</td>
                  <td>{i.weighed ? "per kg" : <Badge tone="blue">per piece</Badge>}</td>
                  <td className={`num ${Number(i.price) <= 0 ? "font-semibold text-red-700" : ""}`}>{money(i.price, sym)}</td>
                  <td className="num">{editing ? <Input className="!w-20 text-right" inputMode="numeric" value={edit.shelf} onChange={(e) => setEdit({ ...edit, shelf: e.target.value.replace(/\D/g, "").slice(0, 3) })} onKeyDown={(e) => { if (e.key === "Enter") save(); }} /> : i.shelfDays ?? "—"}</td>
                  <td className="num text-ink-soft">{i.tareG ? `${i.tareG} g` : "—"}</td>
                  <td className="whitespace-nowrap text-right">{canEdit && (editing
                    ? <><Button type="button" disabled={busy} onClick={save}>Save</Button> <Button type="button" variant="ghost" onClick={() => { setEdit(null); setErr(null); }}>Cancel</Button>{err && <div className="text-[12px] text-red-700">{err}</div>}</>
                    : <><Button type="button" variant="ghost" onClick={() => { setErr(null); setEdit({ variationId: i.variationId, plu: i.plu, shelf: i.shelfDays == null ? "" : String(i.shelfDays) }); }}>Change</Button><Button type="button" variant="ghost" disabled={busy} onClick={() => takeOff([i.productId], i.name)}>Take off</Button></>)}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
      {onlyMissing && missing.length > 0 && (
        <div className="overflow-x-auto rounded-[10px] border border-line bg-white"><table className="dt"><thead><tr><th>Item without a scale code</th><th>SKU</th></tr></thead>
          <tbody>{missing.map((m) => <tr key={m.variationId}><td><Link href={`/products/${m.productId}`} className="font-semibold hover:underline">{m.name}</Link></td><td className="text-ink-soft">{m.sku}</td></tr>)}</tbody></table></div>
      )}
      <p className="text-[12.5px] text-ink-soft">Prices are the items&apos; selling prices with tax (a scale set to a price group uses that group&apos;s price). Weighed items are priced per kg, others per piece — set on the product (&quot;Weighed on the scale&quot;). Tare comes from the product&apos;s default tare.</p>
      {adding && <AddItems onClose={() => setAdding(false)} onDone={() => { setAdding(false); router.refresh(); }} sym={sym} />}
      {confirmDialog}
    </div>
  );
}

function AddItems({ onClose, onDone, sym }: { onClose: () => void; onDone: () => void; sym: string }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Array<{ id: number; name: string; sku: string; weighed: boolean; category: string | null; price: string }> | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, start] = useTransition();
  // searched on the server as the user types (a short pause first, so each key doesn't ask)
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => { void searchScaleCandidatesAction({ q }).then((r) => { if (live) setRows(r.ok ? r.data : []); }); }, q ? 250 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [q]);
  const add = () => start(async () => {
    const r = await setOnScaleAction({ productIds: [...picked], on: true });
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast(`${r.data.changed} item${r.data.changed === 1 ? "" : "s"} put on the scales${r.data.coded ? `, ${r.data.coded} code${r.data.coded === 1 ? "" : "s"} given` : ""}`);
    onDone();
  });
  return (
    <Modal title="Add items to the scales" onClose={onClose} width="w-[640px]">
      <div className="flex flex-col gap-2 p-4">
        <Input autoFocus placeholder="Search name, SKU or category" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="max-h-[50vh] overflow-auto rounded border border-line">
          {rows?.length ? rows.map((r) => (
            <label key={r.id} className="flex cursor-pointer items-center gap-2 border-b border-line-soft px-3 py-1.5 last:border-0 hover:bg-zebra">
              <input type="checkbox" checked={picked.has(r.id)} onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(r.id); else n.delete(r.id); return n; })} />
              <span className="flex-1"><b className="font-semibold">{r.name}</b> <span className="text-[12px] text-ink-soft">{r.sku}{r.category ? ` · ${r.category}` : ""}</span></span>
              <span className="text-[12.5px] tabular-nums">{money(r.price, sym)}{r.weighed ? " /kg" : ""}</span>
            </label>
          )) : <p className="p-3 text-[13px] text-ink-soft">{rows === null ? "Searching…" : "No products found that aren't on the scales already."}</p>}
        </div>
        <Checkbox label="Pick every item shown" checked={!!rows?.length && rows.every((r) => picked.has(r.id))} onChange={(e) => setPicked(e.target.checked ? new Set([...picked, ...(rows ?? []).map((r) => r.id)]) : new Set())} />
        <p className="text-[12.5px] text-ink-soft">Each item gets the next free scale code (Settings › first code). Change a code afterwards on the list.</p>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose} hotkey="Esc">Cancel</Button><Button type="button" disabled={busy || !picked.size} onClick={add}>{busy ? "Adding…" : `Put ${picked.size || ""} on the scales`}</Button></div>
      </div>
    </Modal>
  );
}
