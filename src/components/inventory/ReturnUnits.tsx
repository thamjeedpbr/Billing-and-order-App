"use client";
import { useState } from "react";
import { UnitPicker, type PickUnit } from "./UnitPicker";
import { serialNote, normaliseSerial } from "@/lib/serials";

/**
 * "Which units?" on a line of a return / adjustment / transfer (docs/25 M0 polish). On a return only the units of that
 * line are offered (`units`: sold on the invoice line / received on the purchase line); stock screens pass `load` (the
 * units at the shop). Posts them as one hidden field, one serial per line; picking sets the qty to the number picked.
 */
export function ReturnUnits({ name, units, load, value, onChange, qty, label = "Which units come back?", exclude = [] }: {
  name: string; units?: string[]; load?: (q: string) => Promise<PickUnit[]>; value: string[]; onChange: (v: string[]) => void; qty: number; label?: string; exclude?: string[];
}) {
  const [open, setOpen] = useState(false);
  if (!load && !(units ?? []).length && !value.length) return null;
  const off = qty > 0 && value.length !== qty;
  return (
    <>
      <input type="hidden" name={name} value={value.join("\n")} />
      <button type="button" onClick={() => setOpen(true)}
        className={`mt-1 block max-w-full truncate rounded border px-2 py-0.5 text-left font-mono text-[11.5px] ${off ? "border-amber-400 bg-amber-50 text-amber-800" : "border-line text-ink-soft"}`}>
        {value.length ? serialNote(value) : label}{off ? ` (${value.length} of ${qty})` : ""}
      </button>
      {open && (
        <UnitPicker title={label} picked={value} confirmLabel="Use" exclude={exclude}
          load={load ?? (async (q) => { const n = normaliseSerial(q); return (units ?? []).filter((u) => !n || u.includes(n)).map((u) => ({ serialNumber: u })); })}
          onPick={(u) => { onChange(u.map((x) => x.serialNumber)); setOpen(false); }} onClose={() => setOpen(false)} />
      )}
    </>
  );
}
