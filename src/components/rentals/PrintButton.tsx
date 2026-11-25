"use client";
import { useEffect } from "react";
import { printPage } from "@/lib/desktop";

/** Opens the print dialog once the page is ready, plus a button to print again (hidden on paper). */
export function PrintButton({ auto = true }: { auto?: boolean }) {
  // printPage, not window.print(): the Android tablet app has no window.print (it opens Android's print screen)
  useEffect(() => { if (auto) { const t = setTimeout(() => void printPage(), 300); return () => clearTimeout(t); } }, [auto]);
  return <button type="button" onClick={() => void printPage()} className="no-print fixed right-4 top-4 rounded-lg border border-line bg-white px-3 py-1.5 text-[13px] font-semibold shadow">Print</button>;
}
