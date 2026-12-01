"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Checkbox, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { parseScaleBarcode, type ScaleBarcode } from "@/lib/barcode/scan";
import { gtinCheckDigit } from "@/lib/barcode/ean";
import type { ActionResult } from "@/lib/validation/common";

/** How a weighing scale's own labels are read at the counter: prefix, item code, then the weight or the price. */
export function ScaleBarcodeCard({ scale, save: saveAction }: { scale: ScaleBarcode; save: (v: ScaleBarcode) => Promise<ActionResult<unknown>> }) {
  const router = useRouter();
  const [s, setS] = useState<ScaleBarcode>(scale);
  const [busy, start] = useTransition();
  const [errs, setErrs] = useState<Record<string, string[] | undefined>>({});
  const set = <K extends keyof ScaleBarcode>(k: K, v: ScaleBarcode[K]) => setS((x) => ({ ...x, [k]: v }));
  // a worked example: item 42, 1.250 kg (or 125.00)
  const body = `${s.prefix}${"42".padStart(s.itemDigits, "0")}${String(Math.round((s.value === "price" ? 125 : 1.25) * 10 ** s.decimals)).padStart(s.valueDigits, "0").slice(-s.valueDigits)}`;
  const example = body.length === 12 ? body + gtinCheckDigit(body) : body;
  const read = parseScaleBarcode(example, { ...s, enabled: true });
  const save = () => start(async () => {
    setErrs({});
    const r = await saveAction(s);
    if (r.ok) { toast("Scale label settings saved"); router.refresh(); } else { setErrs(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); }
  });
  return (
    <Card>
      <h2 className="mb-1 font-bold">Weighing-scale labels</h2>
      <p className="mb-2 text-[12px] text-ink-soft">A label scale prints a barcode that holds the item&apos;s code and its weight (or the pack&apos;s price). Set the same pattern here as on the scale, and the counter reads it: scanning adds the item with that weight. The item code is matched to the item&apos;s scale code (Weighing scales › Scale items), else its SKU — leading zeros don&apos;t matter.</p>
      <Checkbox label="Read weighing-scale labels at the counter" checked={s.enabled} onChange={(e) => set("enabled", e.target.checked)} />
      {s.enabled && (<>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
          <Field label="Starts with" hint="21 to 29" error={errs.prefix}><Input value={s.prefix} maxLength={3} inputMode="numeric" onChange={(e) => set("prefix", e.target.value.replace(/\D/g, ""))} /></Field>
          <Field label="Item code digits" error={errs.itemDigits}><Input type="number" min={3} max={7} value={s.itemDigits} onChange={(e) => set("itemDigits", Number(e.target.value))} /></Field>
          <Field label="The scale puts in"><Select value={s.value} onChange={(e) => set("value", e.target.value as ScaleBarcode["value"])}><option value="weight">The weight</option><option value="price">The price</option></Select></Field>
          <Field label={s.value === "price" ? "Price digits" : "Weight digits"} error={errs.valueDigits}><Input type="number" min={4} max={6} value={s.valueDigits} onChange={(e) => set("valueDigits", Number(e.target.value))} /></Field>
          <Field label="Of those, decimals" error={errs.decimals}><Input type="number" min={0} max={3} value={s.decimals} onChange={(e) => set("decimals", Number(e.target.value))} /></Field>
        </div>
        <p className="mt-2 text-[12.5px]">Example: <span className="font-mono">{example}</span> → {read ? <>item <b>{read.itemCode.replace(/^0+(?=.)/, "")}</b>, {read.kind === "price" ? <>price <b>{read.value.toFixed(2)}</b></> : <>weight <b>{read.value}</b></>}</> : <span className="text-red-700">can&apos;t be read with these numbers</span>}
          {example.length !== 13 && <span className="text-ink-soft"> · most scales print 13 digits (prefix + item + value = 12, then a check digit)</span>}</p>
      </>)}
      <Button type="button" variant="secondary" className="mt-2" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save scale labels"}</Button>
    </Card>
  );
}
