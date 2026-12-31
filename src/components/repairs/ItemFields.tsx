"use client";
import type { ReactNode } from "react";
import { Field, Input, Select } from "@/components/ui";
import { CameraScan } from "@/components/shared/CameraScan";
import type { RepairItemType } from "@/lib/services/repair-items";
import { BrandModelFields, type Catalog } from "./BrandModelFields";

export type ItemValues = { deviceType: string; imei: string; imei2: string; brand: string; model: string; colour: string; /** the other company's job number */ refNo: string; itemDetails: Record<string, string> };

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

/** `part`: "main" = brand, model, number and colour (New job); "more" = second number and the type's own fields; left out = all. */
export function ItemFields({ type: t, v, set, onId, suggestions, catalog, part, refLabel = "", autoFocus = false }: {
  type: RepairItemType; v: ItemValues; set: (p: Partial<ItemValues>) => void; catalog: Catalog; part?: "main" | "more";
  /** Settings › Repair: what the box beside the number is called; "" = not used */ refLabel?: string;
  /** the main number was typed or scanned: look the item up */ onId?: (id: string) => void;
  suggestions?: { brands: string[]; models: Array<{ brand: string; model: string }> }; autoFocus?: boolean;
}): ReactNode {
  const number = <div className="max-sm:col-span-2"><Field label={t.idLabel}><div className="flex gap-1.5"><Input value={v.imei} onChange={(e) => set({ imei: e.target.value })} onBlur={() => onId?.(v.imei)} placeholder={t.idHint} className="min-w-0 flex-1 font-mono" maxLength={40} autoFocus={autoFocus && part !== "main"} autoComplete="off" /><CameraScan label="" className="!h-auto !w-11 shrink-0 self-stretch" onScan={(x) => { set({ imei: x }); onId?.(x); }} /></div></Field></div>;
  const ref = refLabel ? <div className={part === "main" ? "max-sm:col-span-2" : undefined}><Field label={refLabel}><Input value={v.refNo} onChange={(e) => set({ refNo: e.target.value })} className="font-mono" maxLength={60} autoComplete="off" /></Field></div> : null;
  const names = <BrandModelFields brand={v.brand} model={v.model} deviceType={v.deviceType} set={set} catalog={catalog} typed={suggestions} brandHint={t.brandHint} modelHint={t.modelHint} autoFocus={autoFocus && part === "main"} />;
  const colour = <div className={part === "main" ? "max-sm:col-span-2" : undefined}><Field label="Colour"><Input value={v.colour} onChange={(e) => set({ colour: e.target.value })} maxLength={40} /></Field></div>;
  const more = <>
    {part !== "more" && colour}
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
  </>;
  if (part === "main") return <div className="grid grid-cols-2 gap-3 sm:gap-x-4">{names}{number}{ref}{colour}</div>;
  if (part === "more" && !t.fields.length && !t.id2Label && !v.imei2) return null;
  return <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{part !== "more" && <>{number}{ref}{names}</>}{more}</div>;
}
