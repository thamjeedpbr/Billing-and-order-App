"use client";
import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import { isDesktopApp, printPage } from "@/lib/desktop";
/**
 * `kind`: an 80 mm receipt or the A4 invoice — the desktop app sends each to its own printer.
 * `autoClose` (`?auto=1`, the counter printing after a bill): in the desktop app the window closes itself once the
 * receipt has printed, so it never sits on top of the counter; if printing failed it stays open to try again.
 */
/** Inside a preview (Settings › Print templates draws the template on its own page): no print dialog, no buttons. */
const InPreview = createContext(false);
export const PrintPreview = ({ children }: { children: React.ReactNode }) => <InPreview.Provider value>{children}</InPreview.Provider>;

const noSubscribe = () => () => {};
const previewWait = (): null | "window" | "frame" =>
  new URLSearchParams(window.location.search).get("preview") !== "1" ? null : window.parent !== window ? "frame" : "window";

export function ReceiptAutoPrint({ kind = "receipt", autoClose = false, auto = true }: { kind?: "receipt" | "document"; autoClose?: boolean; /** false: only the Print again button */ auto?: boolean }) {
  const preview = useContext(InPreview);
  // `?preview=1` (POS "Show print preview"): show the receipt and wait for a tap on Print; inside the browser's preview
  // panel (a frame on the counter, pos/receipt-print.ts) the panel has the buttons, so none here
  const wait = useSyncExternalStore(noSubscribe, previewWait, () => null);
  useEffect(() => {
    if (preview || !auto || new URLSearchParams(window.location.search).get("preview") === "1") return;
    const t = setTimeout(() => void printPage(kind).then((r) => { if (autoClose && r.ok && isDesktopApp()) window.close(); }), 300);
    return () => clearTimeout(t);
  }, [kind, autoClose, preview, auto]);
  if (preview || wait === "frame") return null;
  if (wait === "window") {
    const go = () => void printPage(kind).then((r) => { if (autoClose && r.ok && isDesktopApp()) window.close(); });
    return <div className="no-print mt-3 flex justify-center gap-2 text-[14px]"><button autoFocus onClick={go} className="rounded bg-[#2563eb] px-5 py-1.5 font-semibold text-white">Print</button><button onClick={() => window.close()} className="rounded border px-4 py-1.5">Close</button></div>;
  }
  return <div className="no-print mt-3 flex justify-center gap-2 text-[12px]"><button onClick={() => printPage(kind)} className="rounded border px-3 py-1">Print again</button><button onClick={() => window.close()} className="rounded border px-3 py-1">Close</button></div>;
}
