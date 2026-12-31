"use client";
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { desktop, isAndroidApp, isDesktopApp, printPage } from "@/lib/desktop";
import { pagePrinter, type CounterPrinter } from "@/lib/print/counter";
import { setPrintPreviewPref } from "@/lib/print/preview-pref";
/**
 * `kind`: an 80 mm receipt or the A4 invoice — the desktop app sends each to its own printer.
 * `autoClose` (`?auto=1`, the counter printing after a bill): in the desktop app the window closes itself once the
 * receipt has printed, so it never sits on top of the counter; if printing failed it stays open to try again.
 */
/** Inside a preview (Settings › Print templates draws the template on its own page): no print dialog, no buttons. */
const InPreview = createContext(false);
export const PrintPreview = ({ children }: { children: React.ReactNode }) => <InPreview.Provider value>{children}</InPreview.Provider>;

/** "Show print preview" for print pages (lib/print/preview-pref.ts), resolved by the (print) layout. */
const PreviewDefault = createContext(false);
export const PrintPreviewDefault = ({ on, children }: { on: boolean; children: React.ReactNode }) => <PreviewDefault.Provider value={on}>{children}</PreviewDefault.Provider>;

/** The "Printer for this counter" of this device and the bill on the page (print/doc/[kind]/[id]): its receipt goes there. */
type SaleOnPrinter = { saleId: number; printer: CounterPrinter };
const OnPrinter = createContext<SaleOnPrinter | null>(null);
export const ReceiptOnPrinter = ({ to, children }: { to: SaleOnPrinter | null; children: React.ReactNode }) => <OnPrinter.Provider value={to}>{children}</OnPrinter.Provider>;
// Android has one screen: this page replaced the app, so the page itself collects what the tablet's Bluetooth printer gets
const Collector = dynamic(() => import("./BluetoothPrinting").then((m) => m.BluetoothPrinting), { ssr: false });

/**
 * How this page was opened:
 *  - `?preview=1` (the POS's "Show print preview"): wait — in a frame on the counter the panel around it has the buttons;
 *  - `?preview=0`, `?auto=1` (the counter after a bill) or a hidden frame: print now, the general setting does not apply;
 *  - else a print page opened from a Print button: the general setting decides.
 */
type Opened = "ssr" | "frame-wait" | "window-wait" | "now" | "button";
const noSubscribe = () => () => {};
const opened = (): Opened => {
  const q = new URLSearchParams(window.location.search);
  const framed = window.parent !== window;
  if (q.get("preview") === "1") return framed ? "frame-wait" : "window-wait";
  if (q.get("preview") === "0" || q.get("auto") === "1" || framed) return "now";
  return "button";
};

/** For every self-printing page: `ready` once on the client; `wait` = show the page and print on a tap. */
export function usePrintWait(): { ready: boolean; wait: null | "window" | "frame"; /** opened from a Print button, so the device switch applies */ choosable: boolean } {
  const o = useSyncExternalStore(noSubscribe, opened, () => "ssr" as const);
  const general = useContext(PreviewDefault);
  const wait = o === "frame-wait" ? "frame" : o === "window-wait" || (o === "button" && general) ? "window" : null;
  return { ready: o !== "ssr", wait, choosable: o === "button" };
}

/** "Show preview first on this device" — kept for this device; takes effect on the next print. */
export function PreviewSwitch({ className = "" }: { className?: string }) {
  const [on, setOn] = useState(useContext(PreviewDefault));
  return (
    <label className={`no-print flex cursor-pointer items-center justify-center gap-1.5 text-[12px] text-ink-soft ${className}`} title="On: each print shows the page first and prints on a tap on Print. Off: it prints straight away.">
      <input type="checkbox" checked={on} onChange={(e) => { setOn(e.target.checked); setPrintPreviewPref(e.target.checked); }} className="h-3.5 w-3.5 accent-accent" />
      Show print preview on this device
    </label>
  );
}

/** Prints the page once it has loaded, unless "Show print preview" is on. */
export function useAutoPrint(enabled: boolean, go: () => void, delay = 300) {
  const { ready, wait } = usePrintWait();
  useEffect(() => {
    if (!enabled || !ready || wait) return;
    const t = setTimeout(go, delay);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `go` is a fresh closure each render; run once per state
  }, [enabled, ready, wait, delay]);
}

/** The Print / Close bar of a page waiting for a tap (Print has the focus, so Enter prints). */
export function WaitBar({ go }: { go: () => void }) {
  return <div className="no-print mt-3 flex justify-center gap-2 text-[14px]"><button autoFocus onClick={go} className="rounded bg-[#2563eb] px-5 py-1.5 font-semibold text-white">Print</button><button onClick={() => window.close()} className="rounded border px-4 py-1.5">Close</button></div>;
}

export function ReceiptAutoPrint({ kind = "receipt", autoClose = false, auto = true }: { kind?: "receipt" | "document"; autoClose?: boolean; /** false: only the Print again button */ auto?: boolean }) {
  const preview = useContext(InPreview);
  const { ready, wait, choosable } = usePrintWait();
  const onPrinter = useContext(OnPrinter);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ name: string; done: boolean } | null>(null);
  /** The network or Bluetooth printer chosen for this counter, else null: the page prints as before. */
  const target = () => (kind === "receipt" && onPrinter ? pagePrinter({ desktopApp: isDesktopApp(), androidApp: isAndroidApp(), framed: window.parent !== window, printer: onPrinter.printer }) : null);
  const print = async (o?: { ask?: boolean }) => {
    const to = o?.ask ? null : target();
    let r: { ok: boolean; error?: string };
    setError(null);
    if (to) {
      setSent({ name: to.name, done: false });
      r = await import("./page-to-printer").then((m) => m.printPageOn(onPrinter!.saleId, to)).catch(() => ({ ok: false, error: "This receipt can't be drawn for this printer here." }));
      setSent(r.ok ? { name: to.name, done: true } : null);
    } else { setSent(null); r = await printPage(kind, o); }
    setError(r.ok || /cancel/i.test(r.error ?? "") ? null : r.error ?? "The receipt did not print.");
    if (autoClose && r.ok && isDesktopApp()) window.close();
  };
  const busy = !!sent && !sent.done; // one tap, one receipt
  const go = () => { if (!busy) void print(); };
  useAutoPrint(!preview && auto, go);
  if (preview || wait === "frame") return null;
  const sw = choosable && <PreviewSwitch className="mt-1.5" />;
  // the desktop app printed to its chosen printer and that failed: say why, and offer the system dialog (newer apps)
  const failed = error && (
    <div role="alert" className="no-print mt-3 rounded border border-red-300 bg-red-50 p-2 text-center text-[12.5px] text-red-800">
      <b>Not printed.</b> {error}
      {(onPrinter || !!desktop()?.printers) && <button onClick={() => void print({ ask: true })} className="mx-auto mt-1.5 block rounded border border-red-300 bg-white px-3 py-1">Print on another printer</button>}
    </div>
  );
  const state = <>{ready && onPrinter?.printer.bluetooth && isAndroidApp() && <Collector />}{sent && <p role="status" className="no-print mt-3 text-center text-[12.5px]">{sent.done ? `Printed on ${sent.name}` : `Sending to ${sent.name}…`}</p>}</>;
  if (wait === "window") return <>{state}{failed}<WaitBar go={go} />{sw}</>;
  return <>{state}{failed}<div className="no-print mt-3 flex justify-center gap-2 text-[12px]"><button onClick={go} disabled={busy} className="rounded border px-3 py-1 disabled:opacity-50">Print again</button><button onClick={() => window.close()} className="rounded border px-3 py-1">Close</button></div>{sw}</>;
}
