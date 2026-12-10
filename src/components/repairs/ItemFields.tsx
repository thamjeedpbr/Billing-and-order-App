"use client";
import { useId, type ReactNode } from "react";
import { Field, Input, Select } from "@/components/ui";
import { CameraScan } from "@/components/shared/CameraScan";
import type { RepairItemType } from "@/lib/services/repair-items";

export type ItemValues = { deviceType: string; imei: string; imei2: string; brand: string; model: string; colour: string; itemDetails: Record<string, string> };

/** What is being repaired: one tap. A single sliding row on phones, all of them on a wider screen. */
export function ItemTypePicker({ types, value, onChange }: { types: RepairItemType[]; value: string; onChange: (key: string) => void }) {
  if (types.length < 2) return null;
  return (
    <div className="relative -mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none] sm:flex-wrap sm:overflow-visible" role="radiogroup" aria-label="What is it">
      {types.map((t) => {
        const on = t.key === value;
        return (
          <button key={t.key} type="button" role="radio" aria-checked={on} onClick={() => onChange(t.key)}
            ref={on ? (el) => { if (el && el.parentElement && el.offsetLeft + el.offsetWidth > el.parentElement.clientWidth + el.parentElement.scrollLeft) el.parentElement.scrollLeft = el.offsetLeft - 44; } : undefined}
            className={`flex shrink-0 items-center gap-1.5 rounded-[10px] border px-3 text-[14px] font-medium max-sm:h-[62px] max-sm:min-w-[76px] max-sm:flex-col max-sm:justify-center max-sm:gap-0.5 max-sm:px-2 max-sm:text-[12.5px] sm:h-[38px] ${on ? "border-accent bg-brand-soft text-accent-2 ring-1 ring-accent" : "border-line bg-white text-ink hover:bg-sel"}`}>
            <span className="text-[16px] max-sm:text-[21px] max-sm:leading-none" aria-hidden>{t.icon}</span><span className="whitespace-nowrap">{t.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** The item's number(s), brand, model, colour and its type's own fields. */
export function ItemFields({ type: t, v, set, onId, suggestions, autoFocus = false }: {
  type: RepairItemType; v: ItemValues; set: (p: Partial<ItemValues>) => void;
  /** the main number was typed or scanned: look the item up */ onId?: (id: string) => void;
  suggestions?: { brands: string[]; models: Array<{ brand: string; model: string }> }; autoFocus?: boolean;
}): ReactNode {
  const uid = useId();
  const models = [...new Set((suggestions?.models ?? []).filter((m) => !v.brand || !m.brand || m.brand.toLowerCase() === v.brand.trim().toLowerCase()).map((m) => m.model))].slice(0, 80);
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      <div className="max-sm:col-span-2"><Field label={t.idLabel}><div className="flex gap-1.5"><Input value={v.imei} onChange={(e) => set({ imei: e.target.value })} onBlur={() => onId?.(v.imei)} placeholder={t.idHint} className="min-w-0 flex-1 font-mono" maxLength={40} autoFocus={autoFocus} autoComplete="off" /><CameraScan label="" className="!h-auto !w-11 shrink-0 self-stretch" onScan={(x) => { set({ imei: x }); onId?.(x); }} /></div></Field></div>
      <Field label="Brand"><Input value={v.brand} onChange={(e) => set({ brand: e.target.value })} placeholder={t.brandHint} list={`${uid}b`} autoComplete="off" /></Field>
      <Field label="Model"><Input value={v.model} onChange={(e) => set({ model: e.target.value })} placeholder={t.modelHint} list={`${uid}m`} autoComplete="off" /></Field>
      <Field label="Colour"><Input value={v.colour} onChange={(e) => set({ colour: e.target.value })} /></Field>
      {(t.id2Label || v.imei2) && <Field label={t.id2Label ?? "Second no."}><Input value={v.imei2} onChange={(e) => set({ imei2: e.target.value })} className="font-mono" maxLength={40} autoComplete="off" /></Field>}
      {t.fields.map((f) => {
        const val = v.itemDetails[f.key] ?? "", put = (x: string) => set({ itemDetails: { ...v.itemDetails, [f.key]: x } });
        return (
          <Field key={f.key} label={f.unit && f.unit.toLowerCase() !== f.label.toLowerCase() ? `${f.label} (${f.unit})` : f.label}>
            {f.kind === "pick" ? <Select value={val} onChange={(e) => put(e.target.value)}><option value="">—</option>{[...(f.choices ?? []), ...(val && !f.choices?.includes(val) ? [val] : [])].map((c) => <option key={c} value={c}>{c}</option>)}</Select>
              : <Input value={val} onChange={(e) => put(f.kind === "number" ? e.target.value.replace(/[^0-9.]/g, "") : e.target.value)} inputMode={f.kind === "number" ? "decimal" : undefined} maxLength={120} autoComplete="off" />}
          </Field>
        );
      })}
      <datalist id={`${uid}b`}>{(suggestions?.brands ?? []).map((b) => <option key={b} value={b} />)}</datalist>
      <datalist id={`${uid}m`}>{models.map((m) => <option key={m} value={m} />)}</datalist>
    </div>
  );
}
