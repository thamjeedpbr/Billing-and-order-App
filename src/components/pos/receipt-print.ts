"use client";
import { createContext, useContext, useSyncExternalStore } from "react";
import { toast } from "@/components/ui/toast";
import { isAndroidApp, isDesktopApp } from "@/lib/desktop";
import { openSalePrint, type ChangedOrder } from "@/lib/print-sale";
import { receiptRoute, type CounterPrinter } from "@/lib/print/counter";
import type { Band } from "@/lib/print/picture";
import { drawReceipts } from "@/lib/print/receipt-picture";
import { printPicture } from "./counter-print";

/**
 * "Print the receipt" on this device (device-prefs `print`, on unless switched off): after a bill is made at the
 * counter its receipt prints by itself, and the buttons say "& print" only while that is true.
 */
const ReceiptPrintContext = createContext(true);
export const ReceiptPrintProvider = ReceiptPrintContext.Provider;
export const useReceiptPrint = () => useContext(ReceiptPrintContext);

/** The network or Bluetooth printer chosen for this counter (device-prefs `printer`), null = none. */
const CounterPrinterContext = createContext<CounterPrinter | null>(null);
export const CounterPrinterProvider = CounterPrinterContext.Provider;
export const useCounterPrinter = () => useContext(CounterPrinterContext);

const never = () => () => {};
/**
 * Can this device print a receipt without leaving the counter? Not the Android app: it has one screen, so opening the
 * receipt would replace the "give back" screen. There the receipt stays a tap on Print, and nothing promises more —
 * unless a network printer is chosen for this counter: that needs no window.
 */
export const useCanAutoPrint = (printer: CounterPrinter | null) => useSyncExternalStore(never, () => !!printer || !isAndroidApp(), () => true);

const FRAME_ID = "receipt-print-frame";
const OVERLAY_ID = "receipt-preview";
/**
 * Print the bill's receipt (print/doc/sale/[id], which prints itself on load) without taking the cashier off the counter
 * (lib/print/counter.ts receiptRoute):
 * - the desktop app: its own window, straight to the installed receipt printer, and it closes itself;
 * - a network or Bluetooth printer chosen for this counter (in the desktop app only Bluetooth): drawn here as a picture and sent to it, no window and no dialog;
 * - a browser: a hidden frame on this page, so there is no extra window and nothing for a pop-up blocker to stop.
 * `preview` (device-prefs `preview`, "Show print preview"): the receipt is shown first and prints on a tap on Print —
 * in the desktop app its window waits (`?preview=1`), in a browser it opens over the counter in a panel.
 */
export function printReceipt(id: number, blockedMessage: string, o: { preview?: boolean; printer?: CounterPrinter | null; onClose?: () => void; /** an order just taken: the slips chosen in Settings › POS settings */ newOrder?: boolean; changed?: ChangedOrder } = {}) {
  const what: Slip = { id, newOrder: o.newOrder, changed: o.changed };
  const printer = o.printer ?? null;
  const route = receiptRoute({ desktopApp: isDesktopApp(), androidApp: isAndroidApp(), printer });
  if (route === "none") return;
  if (route === "desktop") { if (!openSalePrint(id, "receipt", false, true, o.preview, o.newOrder, o.changed)) toast(blockedMessage, "info"); return; }
  document.getElementById(FRAME_ID)?.remove();
  if (o.preview) return showPreview(what, route === "network" ? printer : null, o.onClose);
  if (route === "network") return void sendToPrinter(what, printer!);
  printInFrame(what);
}

/** Print on a tap on the "done" screen: this counter's printer when one is chosen, else the receipt in its own window. */
export function printAgain(id: number, printer: CounterPrinter | null) {
  if (receiptRoute({ desktopApp: isDesktopApp(), androidApp: isAndroidApp(), printer }) === "network") { toast(`Sent to ${printer!.name}`); return void sendToPrinter({ id }, printer!); }
  window.open(`/print/doc/sale/${id}`, "_blank", "width=420,height=700");
}

/** What to print: a bill, or an order (its order bill; with `newOrder` every slip the shop chose). */
type Slip = { id: number; newOrder?: boolean; changed?: ChangedOrder };
const slipUrl = (w: Slip, wait = false) => `/print/doc/sale/${w.id}${[wait ? "preview=1" : "", w.newOrder ? "new=1" : "", w.changed ? `changed=${w.changed}` : ""].filter(Boolean).reduce((q, x) => `${q}${q ? "&" : "?"}${x}`, "")}`;

/** The browser's print dialog, from a hidden frame. */
function printInFrame(what: Slip) {
  document.getElementById(FRAME_ID)?.remove();
  const f = hiddenFrame(slipUrl(what));
  f.id = FRAME_ID;
  f.style.width = f.style.height = "0";
  document.body.appendChild(f);
  setTimeout(() => f.remove(), 120_000); // long after the print dialog is done with it
}
function hiddenFrame(src: string) {
  const f = document.createElement("iframe");
  f.title = "Receipt";
  f.setAttribute("aria-hidden", "true");
  f.tabIndex = -1;
  f.style.cssText = "position:fixed;right:0;bottom:0;border:0";
  f.src = src;
  return f;
}

// ---- the network printer ----
/** A receipt that did not print, with what is needed to try again (CounterPrinter.tsx NotPrintedAlert shows it). */
export type NotPrinted = { what: Slip; printer: string; reason: string; maybe: boolean; retry: () => void };
let current: NotPrinted | null = null;
const listeners = new Set<() => void>();
const setNotPrinted = (v: NotPrinted | null) => { current = v; listeners.forEach((f) => f()); };
export const notPrinted = () => current;
export const subscribeNotPrinted = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const closeNotPrinted = () => setNotPrinted(null);
export const retryNotPrinted = () => { const c = current; setNotPrinted(null); c?.retry(); };
export const printHereInstead = () => { const c = current; setNotPrinted(null); if (c) printInFrame(c.what); };

/** One slip after the other; when one doesn't print the rest wait, so trying again never repeats what came out. */
async function deliver(what: Slip, printer: CounterPrinter, pictures: Band[][]) {
  for (const [i, picture] of pictures.entries()) {
    const r = await printPicture(what.id, printer, picture);
    if (!r.ok) return setNotPrinted({ what, printer: printer.name, reason: r.reason, maybe: r.maybe, retry: () => void deliver(what, printer, pictures.slice(i)) });
  }
}
/** It can't be drawn here (an old browser, a very long bill): the print dialog — never a receipt with "?" for Arabic. */
const CANT_DRAW = "This receipt can't be drawn for this printer here.";
function cantDraw(what: Slip, printer: CounterPrinter, e: unknown) {
  console.error("receipt picture", e);
  if (isAndroidApp()) setNotPrinted({ what, printer: printer.name, reason: CANT_DRAW, maybe: false, retry: () => void sendToPrinter(what, printer) });
  else printInFrame(what);
}
async function sendToPrinter(what: Slip, printer: CounterPrinter) {
  // off the screen but with a real size: the receipt is measured in it. `?preview=1`: the page must not print itself
  const f = hiddenFrame(slipUrl(what, true));
  f.style.cssText = "position:fixed;left:-2000px;top:0;width:900px;height:1200px;border:0";
  let pictures: Band[][];
  try {
    await new Promise<void>((ok, no) => {
      const t = setTimeout(() => no(new Error("The receipt took too long to open")), 20_000);
      f.onload = () => { clearTimeout(t); ok(); };
      document.body.appendChild(f);
    });
    pictures = await drawReceipts(f.contentDocument!, printer.paperWidthMm);
  } catch (e) { return cantDraw(what, printer, e); } finally { f.remove(); }
  await deliver(what, printer, pictures);
}

/** Browser preview: the receipt in a panel over the counter, with Print (Enter) and Close (Esc). Built by hand — it is
 * opened from a plain function after the bill is saved, not from a component. */
function showPreview(what: Slip, printer: CounterPrinter | null, onClose?: () => void) {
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
  frame.src = slipUrl(what, true);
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
  const doPrint = () => {
    const w = frame.contentWindow;
    if (!w || print.disabled) return;
    if (printer) {
      print.disabled = true; // one tap, one receipt
      void drawReceipts(frame.contentDocument!, printer.paperWidthMm).then((pictures) => { done(); return deliver(what, printer, pictures); }, (e) => { done(); cantDraw(what, printer, e); });
      return;
    }
    w.addEventListener("afterprint", done, { once: true }); w.focus(); w.print();
  };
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
