"use client";
import { printPicture } from "@/components/pos/counter-print";
import type { CounterPrinter } from "@/lib/print/counter";
import type { Band } from "@/lib/print/picture";
import { drawReceipt } from "@/lib/print/receipt-picture";

/** Send the receipt on this very page to the counter's network or Bluetooth printer (auto-print.tsx), and wait until it printed. Throws when it can't be drawn. */
export async function printPageOn(saleId: number, printer: CounterPrinter): Promise<{ ok: boolean; error?: string }> {
  let picture: Band[];
  // drawReceipt hides the page's buttons to measure the receipt; here they are still needed
  try { picture = await drawReceipt(document, printer.paperWidthMm); } finally { document.getElementById("picture-css")?.remove(); }
  const r = await printPicture(saleId, printer, picture);
  return r.ok ? r : { ok: false, error: r.maybe ? `${r.reason} It may still come out. Look at the printer before you print again.` : r.reason };
}
