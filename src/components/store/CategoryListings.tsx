"use client";
import { useRef, useState } from "react";
import { Button, Card, Field, Input, Select } from "@/components/ui";
import { shrinkImage } from "@/components/used-devices/shrink";
import type { ActionResult } from "@/lib/validation/common";
import type { CategoryListingRow } from "@/lib/services/store";
import { createOnlineCategoryAction, setCategoryImageAction, setCategoryListingAction } from "@/app/(app)/store/actions";
import { Note, Thumb, Toggle, fieldError, useRun } from "./StoreUI";

/**
 * docs/27 — Online categories (mock-up screen 4): your categories with Shown, a picture and the order (↑ ↓ swap with
 * the neighbour at the same level), plus "New category" on the right.
 */
export function CategoryListings({ rows, canManage, canCreate }: { rows: CategoryListingRow[]; canManage: boolean; canCreate: boolean }) {
  const { run, busy } = useRun();
  const file = useRef<HTMLInputElement>(null);
  const [picFor, setPicFor] = useState<number | null>(null);

  const siblings = (r: CategoryListingRow) => rows.filter((x) => x.parentId === r.parentId);
  const move = async (r: CategoryListingRow, dir: -1 | 1) => {
    const sib = siblings(r);
    const i = sib.indexOf(r), j = i + dir;
    if (j < 0 || j >= sib.length) return;
    // write a clean 10, 20, 30… order for this level with the two swapped, so equal old numbers can't keep them stuck
    const order = [...sib]; [order[i], order[j]] = [order[j]!, order[i]!];
    for (const [k, c] of order.entries()) {
      const want = (k + 1) * 10;
      if (c.sortOrder === want && c.listingId) continue;
      const res = await run(() => setCategoryListingAction({ categoryId: c.categoryId, isVisible: c.isVisible, sortOrder: want }));
      if (!res.ok) return;
    }
  };
  const pick = (id: number) => { setPicFor(id); file.current?.click(); };
  const upload = async (f: File | null) => {
    const id = picFor; setPicFor(null);
    if (!f || !id) return;
    await run(async () => setCategoryImageAction({ categoryId: id, file: await shrinkImage(f) }), "Picture saved");
  };

  const shown = rows.filter((r) => r.isVisible).length;
  return (
    <div className="grid items-start gap-3 lg:grid-cols-[1fr_380px]">
      <div className="overflow-hidden rounded-[10px] border border-line bg-white">
        <table className="dt w-full">
          <thead><tr><th>Category</th><th>Picture</th><th className="num">Products online</th><th>Shown</th>{canManage && <th className="w-40" />}</tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={5} className="py-10 text-center text-ink-soft">No categories yet.</td></tr>}
            {rows.map((r) => {
              const sib = siblings(r), i = sib.indexOf(r);
              return (
                <tr key={r.categoryId} className={r.isVisible ? "" : "opacity-55"}>
                  <td className={r.depth ? "!pl-8" : ""}>{r.depth ? <span className="mr-1 text-ink-soft">└</span> : null}<b className={r.depth ? "font-medium" : "font-semibold"}>{r.name}</b></td>
                  <td><Thumb url={r.imageUrl} /></td>
                  <td className="num tabular-nums">{r.products}</td>
                  <td><Toggle on={r.isVisible} disabled={!canManage || busy} label={r.isVisible ? "Shown online: click to hide" : "Hidden: click to show"}
                    onChange={(v) => run(() => setCategoryListingAction({ categoryId: r.categoryId, isVisible: v, sortOrder: null }))} /></td>
                  {canManage && (
                    <td className="whitespace-nowrap text-right text-[13px]">
                      <button type="button" disabled={busy || i === 0} onClick={() => move(r, -1)} aria-label="Move up" className="rounded px-1.5 text-ink-soft hover:bg-zebra hover:text-ink disabled:opacity-30">↑</button>
                      <button type="button" disabled={busy || i === sib.length - 1} onClick={() => move(r, 1)} aria-label="Move down" className="rounded px-1.5 text-ink-soft hover:bg-zebra hover:text-ink disabled:opacity-30">↓</button>
                      <button type="button" disabled={busy} onClick={() => pick(r.categoryId)} className="ml-2 font-medium text-accent">{r.imageUrl ? "Change picture" : "Add picture"}</button>
                      {r.imageUrl && <button type="button" disabled={busy} onClick={() => run(() => setCategoryImageAction({ categoryId: r.categoryId, file: null }), "Picture removed")} aria-label="Remove picture" className="ml-1.5 text-ink-soft hover:text-stop">✕</button>}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="border-t border-line-soft bg-zebra px-3 py-1.5 text-[12px] text-ink-soft">{shown} of {rows.length} shown. A sub-category whose parent is hidden shows at the top level.</div>
        <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { const f = e.target.files?.[0] ?? null; e.target.value = ""; void upload(f); }} />
      </div>
      {canManage && canCreate && <NewCategory parents={rows.filter((r) => r.depth === 0)} />}
    </div>
  );
}

function NewCategory({ parents }: { parents: CategoryListingRow[] }) {
  const [name, setName] = useState("");
  const [parentId, setParentId] = useState("");
  const [res, setRes] = useState<ActionResult<unknown> | null>(null);
  const { run, busy } = useRun();
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await run(() => createOnlineCategoryAction({ name, parentId: parentId || null }), `${name.trim()} made and shown online`);
    setRes(r);
    if (r.ok) { setName(""); setParentId(""); }
  };
  return (
    <Card>
      <h2>New category</h2>
      <form onSubmit={create} className="flex flex-col gap-3">
        <Field label="Name" error={fieldError(res, "name")}><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. Combo packs" /></Field>
        <Field label="Under" error={fieldError(res, "parentId")}><Select value={parentId} onChange={(e) => setParentId(e.target.value)}><option value="">Top level</option>{parents.map((p) => <option key={p.categoryId} value={p.categoryId}>{p.name}</option>)}</Select></Field>
        <Note>A normal category: it shows in Products › Categories too, so staff can put products in it. Add its picture in the list once it is made.</Note>
        <div className="flex justify-end"><Button type="submit" disabled={busy || !name.trim()}>Create and show online</Button></div>
      </form>
    </Card>
  );
}
