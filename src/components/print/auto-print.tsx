"use client";
import { createContext, useContext, useEffect } from "react";
import { isDesktopApp, printPage } from "@/lib/desktop";
/**
 * `kind`: an 80 mm receipt or the A4 invoice — the desktop app sends each to its own printer.
 * `autoClose` (`?auto=1`, the counter printing after a bill): in the desktop app the window closes itself once the
 * receipt has printed, so it never sits on top of the counter; if printing failed it stays open to try again.
 */
/** Inside a preview (Settings › Print templates draws the template on its own page): no print dialog, no buttons. */
const InPreview = createContext(false);
export const PrintPreview = ({ children }: { children: React.ReactNode }) => <InPreview.Provider value>{children}</InPreview.Provider>;

export function ReceiptAutoPrint({ kind = "receipt", autoClose = false, auto = true }: { kind?: "receipt" | "document"; autoClose?: boolean; /** false: only the Print again button */ auto?: boolean }) {
  const preview = useContext(InPreview);
  useEffect(() => {
    if (preview || !auto) return;
    const t = setTimeout(() => void printPage(kind).then((r) => { if (autoClose && r.ok && isDesktopApp()) window.close(); }), 300);
    return () => clearTimeout(t);
  }, [kind, autoClose, preview, auto]);
  if (preview) return null;
  return <div className="no-print mt-3 flex justify-center gap-2 text-[12px]"><button onClick={() => printPage(kind)} className="rounded border px-3 py-1">Print again</button><button onClick={() => window.close()} className="rounded border px-3 py-1">Close</button></div>;
}
