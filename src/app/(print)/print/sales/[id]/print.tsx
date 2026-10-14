"use client";
import { useEffect } from "react";
import { printPage } from "@/lib/desktop";
/** `kind`: an 80 mm receipt or the A4 invoice — the desktop app sends each to its own printer. */
export function ReceiptAutoPrint({ kind = "receipt" }: { kind?: "receipt" | "document" }) {
  useEffect(() => { const t = setTimeout(() => printPage(kind), 300); return () => clearTimeout(t); }, [kind]);
  return <div className="no-print mt-3 flex justify-center gap-2 text-[12px]"><button onClick={() => printPage(kind)} className="rounded border px-3 py-1">Print again</button><button onClick={() => window.close()} className="rounded border px-3 py-1">Close</button></div>;
}
