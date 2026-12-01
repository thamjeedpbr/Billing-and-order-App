"use client";
import { useEffect } from "react";
import { isDesktopApp, printPage } from "@/lib/desktop";
/**
 * `kind`: an 80 mm receipt or the A4 invoice — the desktop app sends each to its own printer.
 * `autoClose` (`?auto=1`, the counter printing after a bill): in the desktop app the window closes itself once the
 * receipt has printed, so it never sits on top of the counter; if printing failed it stays open to try again.
 */
export function ReceiptAutoPrint({ kind = "receipt", autoClose = false }: { kind?: "receipt" | "document"; autoClose?: boolean }) {
  useEffect(() => {
    const t = setTimeout(() => void printPage(kind).then((r) => { if (autoClose && r.ok && isDesktopApp()) window.close(); }), 300);
    return () => clearTimeout(t);
  }, [kind, autoClose]);
  return <div className="no-print mt-3 flex justify-center gap-2 text-[12px]"><button onClick={() => printPage(kind)} className="rounded border px-3 py-1">Print again</button><button onClick={() => window.close()} className="rounded border px-3 py-1">Close</button></div>;
}
