"use client";
import { Checkbox, Field, Input, Select } from "@/components/ui";
import { BARCODE_TYPES, BARCODE_TYPE_LABEL, type BarcodeType } from "@/lib/barcode";
import { FIELD_SIZES, LABEL_FIELD_LABEL, pageOf, type FieldSetting, type LabelTemplate } from "@/lib/labels";

/**
 * The boxes that describe a label template: paper and label size, the barcode, and which lines print (on / off, size,
 * bold, order). Used by Settings › Labels (the saved template) and by the label screen ("Change for this print").
 */
export function LabelTemplateFields({ value: t, onChange, errors }: { value: LabelTemplate; onChange: (t: LabelTemplate) => void; errors?: Record<string, string[] | undefined> }) {
  const set = <K extends keyof LabelTemplate>(k: K, v: LabelTemplate[K]) => onChange({ ...t, [k]: v });
  const num = (k: keyof LabelTemplate, min: number, max: number, step = "0.1") => (
    <Input type="number" min={min} max={max} step={step} value={String(t[k] ?? "")} onChange={(e) => set(k, (e.target.value === "" ? 0 : Number(e.target.value)) as never)} className="tabular-nums" />
  );
  const setField = (i: number, p: Partial<FieldSetting>) => set("fields", t.fields.map((f, k) => (k === i ? { ...f, ...p } : f)));
  const move = (i: number, by: number) => {
    const j = i + by;
    if (j < 0 || j >= t.fields.length) return;
    const next = [...t.fields];
    [next[i], next[j]] = [next[j]!, next[i]!];
    set("fields", next);
  };
  const sheet = t.media === "sheet";
  const page = pageOf(t);
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-3 gap-2">
        <Field label="Paper"><Select value={t.media} onChange={(e) => set("media", e.target.value as LabelTemplate["media"])}><option value="sheet">Sheet (A4…)</option><option value="roll">Label roll</option></Select></Field>
        <Field label="Label width (mm)" error={errors?.labelWMm}>{num("labelWMm", 15, 210)}</Field>
        <Field label="Label height (mm)" error={errors?.labelHMm}>{num("labelHMm", 8, 297)}</Field>
        <Field label="Labels across" error={errors?.across}>{num("across", 1, 12, "1")}</Field>
        {sheet && <Field label="Rows on a page" error={errors?.rowsPerPage}>{num("rowsPerPage", 1, 40, "1")}</Field>}
        {sheet && <Field label="Page width (mm)">{num("pageWMm", 20, 420)}</Field>}
        {sheet && <Field label="Page height (mm)">{num("pageHMm", 10, 600)}</Field>}
        {sheet && <Field label="Top edge (mm)" hint="Paper edge to the first label">{num("topMm", 0, 60)}</Field>}
        <Field label={sheet ? "Left edge (mm)" : "Side edge (mm)"} hint={sheet ? undefined : "Backing paper each side"}>{num("leftMm", 0, 60)}</Field>
        <Field label="Gap across (mm)">{num("colGapMm", 0, 30)}</Field>
        {sheet && <Field label="Gap down (mm)">{num("rowGapMm", 0, 30)}</Field>}
        {!sheet && <Field label="Roll type"><Select value={t.rollMark} onChange={(e) => set("rollMark", e.target.value as LabelTemplate["rollMark"])}><option value="gap">Gap between labels</option><option value="blackmark">Black mark</option><option value="continuous">Continuous</option></Select></Field>}
        {!sheet && t.rollMark !== "continuous" && <Field label={t.rollMark === "blackmark" ? "Mark height (mm)" : "Gap down (mm)"}>{num("rollGapMm", 0, 20)}</Field>}
      </div>
      <p className="text-[11.5px] text-ink-soft">{sheet ? `${page.perPage} labels on a ${t.pageWMm} × ${t.pageHMm} mm page` : `Roll ${page.wMm} mm wide · ${t.across} across`}</p>
      <div className="grid grid-cols-3 gap-2">
        <Field label="Barcode kind"><Select value={t.barcodeType} onChange={(e) => set("barcodeType", e.target.value as BarcodeType)}>{BARCODE_TYPES.map((b) => <option key={b} value={b}>{BARCODE_TYPE_LABEL[b]}</option>)}</Select></Field>
        <Field label="Price shown"><Select value={t.priceMode} onChange={(e) => set("priceMode", e.target.value as LabelTemplate["priceMode"])}><option value="inc">With tax</option><option value="exc">Before tax</option></Select></Field>
        <div className="flex items-end pb-1.5"><Checkbox label="Digits under the bars" checked={t.showCodeText} onChange={(e) => set("showCodeText", e.target.checked)} /></div>
      </div>
      <div>
        <div className="mb-1 text-[12px] font-semibold text-ink-soft">Lines on the label — top to bottom</div>
        <div className="rounded border border-line">
          {t.fields.map((f, i) => (
            <div key={f.key} className={`flex items-center gap-2 px-2 py-1 text-[13px] ${i ? "border-t border-line-soft" : ""} ${f.on ? "" : "text-ink-soft"}`}>
              <input type="checkbox" checked={f.on} onChange={(e) => setField(i, { on: e.target.checked })} aria-label={`Print ${LABEL_FIELD_LABEL[f.key]}`} className="h-4 w-4 accent-accent" />
              <span className="min-w-0 flex-1 truncate">{LABEL_FIELD_LABEL[f.key]}</span>
              {f.key !== "barcode" && <>
                <span className="flex overflow-hidden rounded border border-line" role="group" aria-label={`${LABEL_FIELD_LABEL[f.key]} size`}>
                  {FIELD_SIZES.map((sz) => <button key={sz} type="button" onClick={() => setField(i, { size: sz })} aria-pressed={f.size === sz} className={`h-6 w-6 text-[11px] font-semibold ${f.size === sz ? "bg-brand text-white" : "bg-white text-ink-soft hover:bg-zebra"}`}>{sz}</button>)}
                </span>
                <button type="button" onClick={() => setField(i, { bold: !f.bold })} aria-pressed={f.bold} title="Bold" className={`h-6 w-6 rounded border border-line text-[12px] font-bold ${f.bold ? "bg-brand text-white" : "bg-white text-ink-soft hover:bg-zebra"}`}>B</button>
              </>}
              <button type="button" onClick={() => move(i, -1)} disabled={i === 0} title="Move up" aria-label={`Move ${LABEL_FIELD_LABEL[f.key]} up`} className="h-6 w-5 text-ink-soft hover:text-ink disabled:opacity-30">↑</button>
              <button type="button" onClick={() => move(i, 1)} disabled={i === t.fields.length - 1} title="Move down" aria-label={`Move ${LABEL_FIELD_LABEL[f.key]} down`} className="h-6 w-5 text-ink-soft hover:text-ink disabled:opacity-30">↓</button>
            </div>
          ))}
        </div>
      </div>
      {t.fields.some((f) => f.key === "custom" && f.on) && <Field label="Your own line" hint="Printed on every label — an offer, a care note, the shop's phone"><Input value={t.customText ?? ""} maxLength={60} onChange={(e) => set("customText", e.target.value || null)} placeholder="Best before 3 days from packing" /></Field>}
    </div>
  );
}
