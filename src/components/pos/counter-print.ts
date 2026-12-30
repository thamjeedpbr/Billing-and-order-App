"use client";
import { cancelCounterPrint, counterJobStatus, sendReceiptPicture, testCounterPrinter } from "@/lib/services/counter-print-actions";
import type { ActionResult } from "@/lib/validation/common";
import { followJob, NOT_COLLECTED, NOT_COLLECTED_BT, type CounterPrinter, type JobResult } from "@/lib/print/counter";
import type { Band } from "@/lib/print/picture";
import { drawTestPage } from "@/lib/print/receipt-picture";

/** Send a drawn receipt or test page to this counter's network or Bluetooth printer and follow it until it has printed. */
export const OFFLINE_PRINT = "The connection dropped while sending.";
async function send(printer: CounterPrinter, queue: () => Promise<ActionResult<{ jobId: number }>>): Promise<JobResult> {
  const r = await queue().catch(() => null);
  if (!r) return { ok: false, reason: OFFLINE_PRINT, maybe: true }; // the answer was lost, not certainly the receipt
  if (!r.ok) return { ok: false, reason: Object.values(r.error.fieldErrors ?? {})[0]?.[0] ?? r.error.message, maybe: false };
  const jobId = r.data.jobId;
  // held by this very tablet: print now, not at its next round (components/print/BluetoothPrinting.tsx)
  if (printer.bluetooth) window.dispatchEvent(new Event("bt-printers"));
  return followJob({
    status: async () => { const s = await counterJobStatus({ jobId }); return s.ok ? s.data : null; },
    cancel: async () => { const s = await cancelCounterPrint({ jobId }); return s.ok ? s.data : null; },
    wait: (ms) => new Promise((ok) => setTimeout(ok, ms)),
  }, printer.bluetooth ? NOT_COLLECTED_BT : NOT_COLLECTED);
}
export const printPicture = (saleId: number, printer: CounterPrinter, picture: Band[]) => send(printer, () => sendReceiptPicture({ id: saleId, printerId: printer.id, picture }));

export async function testOnCounterPrinter(printer: CounterPrinter): Promise<JobResult> {
  let picture: Band[];
  try { picture = drawTestPage(printer.name, printer.paperWidthMm); } catch { return { ok: false, reason: "This browser can't draw receipts for this printer. Use Chrome or Edge.", maybe: false }; }
  return send(printer, () => testCounterPrinter({ printerId: printer.id, picture }));
}
