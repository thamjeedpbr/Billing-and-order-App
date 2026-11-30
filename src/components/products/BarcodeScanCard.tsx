"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Card, Input } from "@/components/ui";
import { CameraScan } from "@/components/shared/CameraScan";
import { useScannerInput } from "@/components/shared/useScannerInput";
import { lookupBarcodeAction, type BarcodeLookup } from "@/lib/services/barcode-lookup";
import type { BarcodeInfo, GtinKind } from "@/lib/barcode/lookup";

/**
 * Top of the product form (modules/products.md §Barcode lookup): "Has its own barcode?" — scan it (USB / Bluetooth
 * scanner, camera, or typed) and the free product lists fill in what they know. Optional: a product without a maker's
 * barcode skips this, and Generate under More options still makes an in-store one.
 *
 * The box is the same value as the Barcode field under More options (both edit variations[0].barcode); this one has no
 * `name`, so the form posts the code once.
 */
export function BarcodeScanCard({ value, onChange, productId, autoCode, focusFirst = false, onFound, onKind }: {
  /** a new product: the form opens here, ready for a scanner (clicking on the form moves on to the name) */
  focusFirst?: boolean;
  value: string; onChange: (v: string) => void; productId: number | null;
  /** /products/new?barcode=… — look this code up as soon as the form opens */
  autoCode?: string | null;
  onFound: (info: BarcodeInfo) => void;
  /** a maker's barcode (found or not): its kind, so labels print the same bars */
  onKind: (kind: GtinKind) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<BarcodeLookup | { status: "error"; message: string } | null>(null);
  const asked = useRef<string | null>(null);

  const lookup = async (raw: string) => {
    const code = raw.trim();
    if (!code || busy) return;
    asked.current = code;
    setBusy(true);
    const r = await lookupBarcodeAction({ code, exceptProductId: productId });
    setBusy(false);
    if (asked.current !== code) return; // a newer scan came in meanwhile
    if (!r.ok) { setRes({ status: "error", message: r.error.message }); return; }
    setRes(r.data);
    if (r.data.status === "found") { onKind(r.data.info.kind); onFound(r.data.info); }
    else if (r.data.status === "not_found") onKind(r.data.kind);
  };

  // a scanner anywhere on the form (no box needs to be clicked) fills this barcode and looks it up
  useScannerInput((code) => { onChange(code); void lookup(code); });

  useEffect(() => {
    if (!autoCode) return;
    // after the first paint, not inside the effect itself
    const t = setTimeout(() => { onChange(autoCode); void lookup(autoCode); }, 0);
    return () => clearTimeout(t);
    // once, when the form opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0">
          <b className="block text-[15px] font-semibold text-ink">Has its own barcode? <span className="font-normal text-ink-soft">(optional)</span></b>
          <span className="block text-[13px] text-ink-soft">Scan the code on the pack — we fill in the name, brand and more when it&apos;s a known product.</span>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <Input value={value} onChange={(e) => { onChange(e.target.value); setRes(null); }} placeholder="Scan or type the barcode" inputMode="numeric" aria-label="Product's own barcode" autoFocus={focusFirst} data-scan-box
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void lookup(value); } }} className="!w-56 font-mono" />
          <CameraScan label="" onScan={(v) => { onChange(v); void lookup(v); }} />
          <button type="button" onClick={() => void lookup(value)} disabled={busy || !value.trim()}
            className="h-[30px] shrink-0 rounded border border-line bg-white px-3 text-[13px] font-semibold text-accent hover:bg-sel disabled:opacity-50">{busy ? "Looking up…" : "Look up"}</button>
        </div>
      </div>
      {res && <Result res={res} />}
    </Card>
  );
}

function Result({ res }: { res: BarcodeLookup | { status: "error"; message: string } }) {
  const box = "mt-2.5 flex items-center gap-3 rounded-lg px-3 py-2 text-[14px]";
  switch (res.status) {
    case "found": {
      const i = res.info;
      return (
        <div className={`${box} bg-brand-soft text-ink`}>
          {i.imageUrl && <img src={i.imageUrl} alt="" className="h-11 w-11 shrink-0 rounded-md border border-line-soft bg-white object-contain" />}
          <span className="min-w-0"><b className="block font-semibold">{i.name}</b>
            <span className="text-ink-soft">{[i.brand, `from ${i.source}`].filter(Boolean).join(" · ")} — details filled in below. Check them and add the price.</span></span>
        </div>
      );
    }
    case "not_found": return <div className={`${box} bg-zebra text-ink-soft`}>Not in the free product lists. The barcode is kept on this product — fill in the rest.</div>;
    case "in_use": return <div className={`${box} bg-zebra text-ink`}>This barcode is already on <Link href={`/products/${res.productId}`} className="font-semibold text-accent underline">{res.product}</Link> — a barcode can be on one item only.</div>;
    case "instore": return <div className={`${box} bg-zebra text-ink-soft`}>This is a shop-made code (starts with 2), not a maker&apos;s barcode — nothing to look up. It is kept on this product.</div>;
    case "other": return <div className={`${box} bg-zebra text-ink-soft`}>Not a standard product barcode (EAN / UPC), so there is nothing to look up. It is kept on this product.</div>;
    case "unavailable": return <div className={`${box} bg-zebra text-ink-soft`}>Couldn&apos;t reach the product lists just now. The barcode is kept — fill in the rest, or try Look up again later.</div>;
    case "error": return <div className={`${box} bg-zebra text-stop`}>{res.message}</div>;
  }
}
