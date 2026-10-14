"use client";
import { useEffect } from "react";
import { printPage } from "@/lib/desktop";
export function AutoPrint() {
  useEffect(() => { const t = setTimeout(() => printPage(), 400); return () => clearTimeout(t); }, []);
  return <div className="no-print mt-3 flex justify-center gap-2 text-[12px]"><button onClick={() => printPage()} className="rounded border px-3 py-1">Print again</button><button onClick={() => window.close()} className="rounded border px-3 py-1">Close</button></div>;
}
