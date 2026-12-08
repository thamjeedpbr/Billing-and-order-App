"use client";
import { createContext, useContext, useSyncExternalStore } from "react";
import { toast } from "@/components/ui/toast";
import { isAndroidApp, isDesktopApp } from "@/lib/desktop";
import { openSalePrint } from "@/lib/print-sale";

/**
 * "Print the receipt" on this device (device-prefs `print`, on unless switched off): after a bill is made at the
 * counter its receipt prints by itself, and the buttons say "& print" only while that is true.
 */
const ReceiptPrintContext = createContext(true);
export const ReceiptPrintProvider = ReceiptPrintContext.Provider;
export const useReceiptPrint = () => useContext(ReceiptPrintContext);

const never = () => () => {};
/**
 * Can this device print a receipt without leaving the counter? Not the Android app: it has one screen, so opening the
 * receipt would replace the "give back" screen. There the receipt stays a tap on Print, and nothing promises more.
 */
export const useCanAutoPrint = () => useSyncExternalStore(never, () => !isAndroidApp(), () => true);

const FRAME_ID = "receipt-print-frame";
const OVERLAY_ID = "receipt-preview";
/**
 * Print the bill's receipt (print/doc/sale/[id], which prints itself on load) without taking the cashier off the counter:
 * - the desktop app: its own window, straight to the receipt printer, and it closes itself;
 * - a browser: a hidden frame on this page, so there is no extra window and nothing for a pop-up blocker to stop.
 * `preview` (device-prefs `preview`, "Show print preview"): the receipt is shown first and prints on a tap on Print —
 * in the desktop app its window waits (`?preview=1`), in a browser it opens over the counter in a panel.
 */
export function printReceipt(id: number, blockedMessage: string, preview = false, onClose?: () => void) {
  if (isAndroidApp()) return;
  if (isDesktopApp()) { if (!openSalePrint(id, "receipt", false, true, preview)) toast(blockedMessage, "info"); return; }
  document.getElementById(FRAME_ID)?.remove();
  if (preview) return showPreview(id, onClose);
  const f = document.createElement("iframe");
  f.id = FRAME_ID;
  f.title = "Receipt";
  f.setAttribute("aria-hidden", "true");
  f.tabIndex = -1;
  f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  f.src = `/print/doc/sale/${id}`;
  document.body.appendChild(f);
  setTimeout(() => f.remove(), 120_000); // long after the print dialog is done with it
}

/** Browser preview: the receipt in a panel over the counter, with Print (Enter) and Close (Esc). Built by hand — it is
 * opened from a plain function after the bill is saved, not from a component. */
function showPreview(id: number, onClose?: () => void) {
  document.getElementById(OVERLAY_ID)?.remove();
  const back = document.createElement("div");
  back.id = OVERLAY_ID;
  back.setAttribute("role", "dialog");
  back.setAttribute("aria-modal", "true");
  back.setAttribute("aria-label", "Receipt preview");
  back.style.cssText = "position:fixed;inset:0;z-index:2147483000;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:12px";
  const panel = document.createElement("div");
  panel.style.cssText = "background:#fff;border-radius:10px;box-shadow:0 12px 40px rgba(0,0,0,.25);width:min(440px,100%);height:min(760px,100%);display:flex;flex-direction:column;overflow:hidden";
  const frame = document.createElement("iframe");
  frame.title = "Receipt";
  frame.src = `/print/doc/sale/${id}?preview=1`;
  frame.style.cssText = "flex:1;width:100%;border:0;background:#f1f5f9";
  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;gap:8px;padding:10px;border-top:1px solid #e2e8f0";
  const btn = (label: string, primary: boolean) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.style.cssText = `flex:1;height:44px;border-radius:8px;font-size:16px;font-weight:600;cursor:pointer;${primary ? "background:#2563eb;color:#fff;border:0" : "background:#fff;color:#0f172a;border:1px solid #cbd5e1"}`;
    return b;
  };
  const close = btn("Close", false);
  const print = btn("Print", true);
  print.disabled = true; // until the receipt has loaded
  bar.appendChild(close); bar.appendChild(print);
  panel.appendChild(frame); panel.appendChild(bar);
  back.appendChild(panel);
  // `onClose`: back to the counter's search box, so the next scan goes in at once
  const done = () => { document.removeEventListener("keydown", onKey, true); back.remove(); onClose?.(); };
  const doPrint = () => { const w = frame.contentWindow; if (!w || print.disabled) return; w.addEventListener("afterprint", done, { once: true }); w.focus(); w.print(); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(); }
    else if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); doPrint(); }
  };
  frame.addEventListener("load", () => {
    print.disabled = false;
    // web fonts first (lib/currency-signs.ts), as printPage does
    void frame.contentDocument?.fonts?.ready.then(() => print.focus());
    print.focus();
  });
  close.onclick = done;
  print.onclick = doPrint;
  back.addEventListener("click", (e) => { if (e.target === back) done(); });
  document.addEventListener("keydown", onKey, true);
  document.body.appendChild(back);
}
