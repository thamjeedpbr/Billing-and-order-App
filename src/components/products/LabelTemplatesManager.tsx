"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Badge, Button, Card, Checkbox, EmptyState, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { BARCODE_TYPE_LABEL } from "@/lib/barcode";
import type { ScaleBarcode } from "@/lib/barcode/scan";
import { ScaleBarcodeCard } from "@/components/scales/ScaleBarcodeCard";
import { FALLBACK_TEMPLATE, LABEL_PRESETS, pageOf, templateProblem, type LabelRunItem, type LabelTemplate, type SavedLabelTemplate } from "@/lib/labels";
import {
  addLabelPresetsAction, deleteLabelTemplateAction, duplicateLabelTemplateAction, saveLabelTemplateAction, saveScaleBarcodeAction, setDefaultLabelTemplateAction,
} from "@/app/(app)/products/labels/actions";
import { Label } from "./LabelSheet";
import { LabelTemplateFields } from "./LabelTemplateFields";

type Editing = { id: number | null; t: LabelTemplate };
const SAMPLE: LabelRunItem = { key: "sample", variationId: null, product: "Sample product", variation: "500 g", sku: "SKU0001", code: "2000000000015", priceInc: "120.00", priceExc: "101.69", mrp: "135", unit: "kg", byWeight: true, batch: "B12", expiry: "2027-03-31", packed: "2026-11-13", qty: 1 };
const paper = (t: LabelTemplate) => { const p = pageOf(t); return t.media === "sheet" ? `Sheet ${t.pageWMm} × ${t.pageHMm} mm · ${p.perPage} labels` : `Roll · ${t.across} across${t.rollMark === "blackmark" ? " · black mark" : t.rollMark === "continuous" ? " · continuous" : ""}`; };
const strip = (t: SavedLabelTemplate): LabelTemplate => { const { id: _i, isDefault: _d, ...rest } = t; void _i; void _d; return rest; };

/** Settings › Labels: the template list (add, change, copy, default, delete), the ready-made sizes, and scale labels. */
export function LabelTemplatesManager({ templates, scale, shop, sym }: { templates: SavedLabelTemplate[]; scale: ScaleBarcode; shop: string; sym: string }) {
  const router = useRouter();
  const { ask: confirm, confirmDialog: confirmUi } = useConfirm();
  const [busy, start] = useTransition();
  const [edit, setEdit] = useState<Editing | null>(null);
  const [errs, setErrs] = useState<Record<string, string[] | undefined>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const have = new Set(templates.map((t) => t.name.toLowerCase()));
  const offered = LABEL_PRESETS.filter((p) => !have.has(p.template.name.toLowerCase()));
  const [picked, setPicked] = useState<string[]>(() => (templates.length ? [] : ["a4-65", "roll-50x25"]));

  const done = (text: string) => { toast(text); router.refresh(); };
  const act = <T,>(fn: () => Promise<{ ok: true; data: T } | { ok: false; error: { message: string } }>, text: string) => start(async () => { const r = await fn(); if (r.ok) done(text); else toast(r.error.message, "error"); });
  const save = () => start(async () => {
    if (!edit) return;
    setErrs({}); setMsg(null);
    const r = await saveLabelTemplateAction({ ...edit.t, id: edit.id });
    if (r.ok) { setEdit(null); done("Template saved"); return; }
    setErrs(r.error.fieldErrors ?? {}); setMsg(r.error.message);
  });
  const remove = async (t: SavedLabelTemplate) => {
    if (!(await confirm({ title: `Delete "${t.name}"?`, message: "Labels already printed are not affected.", confirmLabel: "Delete", danger: true }))) return;
    act(() => deleteLabelTemplateAction({ id: t.id }), "Template deleted");
  };
  const problem = edit ? templateProblem(edit.t) : null;

  return (
    <div className="flex flex-col gap-3">
      {confirmUi}
      <Card>
        <div className="mb-2 flex items-center gap-2">
          <h2 className="font-bold">Label templates</h2>
          <span className="flex-1" />
          <Button type="button" onClick={() => { setErrs({}); setMsg(null); setEdit({ id: null, t: { ...FALLBACK_TEMPLATE, name: "" } }); }} hotkey="F2" data-hotkey="new">New template</Button>
        </div>
        {!templates.length ? <EmptyState title="No label templates yet" hint="Add the ready-made sizes below, or make your own with New template." /> : (
          <table className="dt">
            <thead><tr><th>Template</th><th>Label</th><th>Paper</th><th>Barcode</th><th /></tr></thead>
            <tbody>{templates.map((t) => (
              <tr key={t.id}>
                <td className="font-medium">{t.name} {t.isDefault && <Badge tone="blue">default</Badge>}</td>
                <td className="tabular-nums">{t.labelWMm} × {t.labelHMm} mm</td>
                <td className="text-ink-soft">{paper(t)}</td>
                <td className="text-ink-soft">{BARCODE_TYPE_LABEL[t.barcodeType]}</td>
                <td className="whitespace-nowrap text-right">
                  <Button type="button" variant="ghost" onClick={() => { setErrs({}); setMsg(null); setEdit({ id: t.id, t: strip(t) }); }}>Change</Button>
                  <Button type="button" variant="ghost" disabled={busy} onClick={() => act(() => duplicateLabelTemplateAction({ id: t.id }), "Copy made")}>Duplicate</Button>
                  {!t.isDefault && <Button type="button" variant="ghost" disabled={busy} onClick={() => act(() => setDefaultLabelTemplateAction({ id: t.id }), `"${t.name}" is now the default`)}>Set default</Button>}
                  <Button type="button" variant="ghost" disabled={busy} onClick={() => void remove(t)} className="!text-red-700">Delete</Button>
                </td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Card>

      {offered.length > 0 && (
        <Card>
          <h2 className="mb-1 font-bold">Ready-made sizes</h2>
          <p className="mb-2 text-[12px] text-ink-soft">Common label sheets and rolls. Add the ones you buy, then fine-tune the edges on a test print.</p>
          <div className="grid gap-x-4 sm:grid-cols-2 lg:grid-cols-3">
            {offered.map((p) => <label key={p.key} className="flex items-center gap-2 py-1 text-[13px]">
              <input type="checkbox" className="h-4 w-4 accent-accent" checked={picked.includes(p.key)} onChange={(e) => setPicked((xs) => (e.target.checked ? [...xs, p.key] : xs.filter((k) => k !== p.key)))} />
              <span><b className="font-medium">{p.template.name}</b><span className="block text-[11.5px] text-ink-soft">{p.hint}</span></span>
            </label>)}
          </div>
          <Button type="button" variant="secondary" className="mt-2" disabled={busy || !picked.some((k) => offered.some((p) => p.key === k))}
            onClick={() => act(() => addLabelPresetsAction({ keys: picked }), "Sizes added")}>Add the ticked sizes</Button>
        </Card>
      )}

      <ScaleBarcodeCard scale={scale} save={saveScaleBarcodeAction} />

      {edit && (
        <Modal title={edit.id ? "Change template" : "New template"} onClose={() => setEdit(null)} width="w-[760px]">
          <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_230px]">
            <div className="flex flex-col gap-3">
              <Field label="Template name" required error={errs.name}><Input value={edit.t.name} maxLength={60} autoFocus onChange={(e) => setEdit({ ...edit, t: { ...edit.t, name: e.target.value } })} placeholder="Shelf labels 38 × 25" /></Field>
              <LabelTemplateFields value={edit.t} onChange={(t) => setEdit({ ...edit, t })} errors={errs} />
            </div>
            <div>
              <div className="mb-1 text-[12px] font-semibold text-ink-soft">One label</div>
              <div className="flex justify-center overflow-auto rounded bg-zebra p-3"><div className="shadow-sm" style={{ zoom: Math.min(1.6, 200 / (edit.t.labelWMm * 3.78)) }}><Label item={SAMPLE} t={edit.t} ctx={{ shop, sym }} /></div></div>
              <p className="mt-1 text-[11.5px] text-ink-soft">A sample item. Lines with nothing to show (no batch, no MRP) are left out.</p>
            </div>
          </div>
          {(problem || msg) && <div className="mt-3"><Alert>{problem?.message ?? msg}</Alert></div>}
          <div className="mt-3 flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setEdit(null)} hotkey="Esc">Cancel</Button>
            <Button type="button" onClick={save} disabled={busy || !!problem || !edit.t.name.trim()} hotkey="Ctrl+S" data-hotkey="save">{busy ? "Saving…" : "Save"}</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
