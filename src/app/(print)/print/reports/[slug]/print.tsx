"use client";
import { useEffect } from "react";
export function AutoPrint() {
  useEffect(() => { const t = setTimeout(() => window.print(), 400); return () => clearTimeout(t); }, []);
  return <div className="no-print mt-3 flex justify-center gap-2 text-[12px]"><button onClick={() => window.print()} className="rounded border px-3 py-1">Print again</button><button onClick={() => window.close()} className="rounded border px-3 py-1">Close</button></div>;
}
