"use client";
import { useState } from "react";
import { Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { nextBarcodeAction } from "@/app/(app)/products/labels/actions";

/**
 * The Barcode box of the product form with a Generate button (modules/products.md §Labels): an item with no barcode of
 * its own gets the shop's next in-store EAN-13 (prefix 20). The number is taken when the button is pressed.
 */
export function LabelBarcodeField({ name, value, onChange }: { name: string; value: string; onChange: (v: string) => void }) {
  const [busy, setBusy] = useState(false);
  const generate = async () => {
    setBusy(true);
    const r = await nextBarcodeAction({});
    setBusy(false);
    if (r.ok) onChange(r.data.barcode); else toast(r.error.message, "error");
  };
  return (
    <div className="flex gap-1">
      <Input name={name} value={value} onChange={(e) => onChange(e.target.value)} className="min-w-0 flex-1" />
      {!value.trim() && <button type="button" onClick={generate} disabled={busy} title="Make a barcode for this item (in-store EAN-13)" className="h-[30px] shrink-0 rounded border border-line bg-white px-2 text-[12px] font-semibold text-accent hover:bg-sel disabled:opacity-60">{busy ? "…" : "Generate"}</button>}
    </div>
  );
}
