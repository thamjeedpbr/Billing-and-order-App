"use client";
import { Select } from "@/components/ui";

export type AdvanceVatOption = { id: number; name: string; rate: number };

/**
 * ZATCA Phase 2 (docs/36 §B2): money taken ahead of a bill gets an advance tax invoice, in the VAT of what it is for.
 * Shown on the receive screens only when the business makes advance invoices; the standard rate is picked first.
 */
export function AdvanceVatPicker({ options, value, onChange }: { options: AdvanceVatOption[]; value: number | null; onChange: (id: number) => void }) {
  if (!options.length) return null;
  return (
    <label className="mt-2 flex flex-col gap-0.5">
      <span className="text-[11px] text-ink-soft">VAT on any part kept as an advance (its advance tax invoice goes to ZATCA)</span>
      <Select value={value ?? options[0]!.id} onChange={(e) => onChange(Number(e.target.value))}>
        {options.map((o) => <option key={o.id} value={o.id}>{o.name} ({o.rate}%)</option>)}
      </Select>
    </label>
  );
}
