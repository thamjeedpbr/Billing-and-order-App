"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { Button, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { desktop, isAndroidApp, isDesktopApp, type DesktopPrinters } from "@/lib/desktop";
import { useT } from "@/lib/i18n";
import { printerCookie, type CounterPrinter } from "@/lib/print/counter";
import { BluetoothPrinterPicker } from "@/components/print/BluetoothPrinting";
import { setDevicePref } from "./device-prefs";
import { testOnCounterPrinter } from "./counter-print";
import { closeNotPrinted, notPrinted, printHereInstead, retryNotPrinted, subscribeNotPrinted } from "./receipt-print";

/**
 * "Printer for this counter" (docs/33 P5): where this device prints. POS › Screens, More on the Simple screen, and
 * Settings › Printers show the same panel.
 * - the desktop app: the printers installed on the computer, one for receipts and one for A4 (window.desktop.printers);
 *   for receipts also the shop's Bluetooth printers, which need no driver (kept in the same cookie as a browser's);
 * - a browser or tablet: the shop's network and Bluetooth receipt printers (Settings › Printers), kept in this browser.
 */
export type CounterPrinterProps = { businessId: number; printers: CounterPrinter[]; chosen: CounterPrinter | null; gone: boolean };
/** A Bluetooth printer's value in the desktop app's receipt list, beside the installed printers' names. */
const BT = "bluetooth:";
type Note = { ok: boolean; text: string } | null;
const never = () => () => {};
/** How this device prints; "browser" until the page runs in it. */
const deviceKind = () => (isDesktopApp() ? (desktop()?.printers ? "desktop" : "old-desktop") : isAndroidApp() ? "android" : "browser");
const useDeviceKind = () => useSyncExternalStore(never, deviceKind, () => "browser" as const);

const NoteLine = ({ note }: { note: Note }) => (note ? <p role="status" className={`mt-1 text-[12.5px] ${note.ok ? "text-emerald-700" : "text-red-700"}`}>{note.text}</p> : null);

export function CounterPrinterPanel(p: CounterPrinterProps) {
  const t = useT();
  const kind = useDeviceKind();
  if (kind === "old-desktop") return <p className="text-[13.5px] text-ink-soft">{t("Choose the printers in this app's Printers menu at the top. Update the app to choose them here.")}</p>;
  return kind === "desktop" ? <DesktopPanel {...p} /> : <BrowserPanel {...p} android={kind === "android"} />;
}

function DesktopPanel({ businessId, printers, chosen, gone }: CounterPrinterProps) {
  const t = useT();
  const router = useRouter();
  const bluetooth = printers.filter((p) => p.bluetooth);
  const [btId, setBtId] = useState(chosen?.bluetooth ? chosen.id : 0);
  const bt = bluetooth.find((p) => p.id === btId) ?? null;
  const [s, setS] = useState<DesktopPrinters | null>(null);
  const [failed, setFailed] = useState(false);
  const [note, setNote] = useState<Record<string, Note>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    desktop()!.printers!.list().then((v) => { if (live) { setS(v); setFailed(!v); } }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);
  if (failed) return <p className="text-[13.5px] text-red-700">{t("This computer's printers could not be listed. Close this and open it again.")}</p>;
  if (!s) return <p className="text-[13.5px] text-ink-soft">{t("Looking for printers…")}</p>;
  const say = (k: string, n: Note) => setNote((x) => ({ ...x, [k]: n }));
  const chooseBluetooth = (id: number) => { setBtId(id); say("receipt", null); setDevicePref("printer", printerCookie(businessId, id || null)); router.refresh(); };
  const choose = async (k: "receipt" | "document", name: string | null) => {
    const v = await desktop()!.printers!.set(k, name).catch(() => null);
    if (v) { setS(v); say(k, null); if (k === "receipt" && (btId || gone)) chooseBluetooth(0); } else say(k, { ok: false, text: t("That printer could not be chosen. Try again.") });
  };
  const test = async (k: "receipt" | "document") => {
    if (k === "receipt" && bt) {
      setBusy(true); say(k, { ok: true, text: t("Sending…") });
      const r = await testOnCounterPrinter(bt);
      say(k, r.ok ? { ok: true, text: t("Printed") } : { ok: false, text: t(r.reason) });
      setBusy(false);
      return;
    }
    setBusy(true); say(k, null);
    const r = await desktop()!.printers!.test(k).catch((e: unknown) => ({ ok: false, error: String(e) }));
    say(k, r.ok ? { ok: true, text: t("Test page sent") } : { ok: false, text: r.error ?? t("The test page did not print") });
    setBusy(false);
  };
  const row = (k: "receipt" | "document", label: string) => {
    const onBt = k === "receipt" && !!bt;
    const missing = s[k] && !s.printers.some((x) => x.name === s[k]);
    return (
      <div className="mt-3">
        <label className="mb-1 block text-[13px] font-semibold" htmlFor={`printer-${k}`}>{label}</label>
        <div className="flex gap-2">
          <Select id={`printer-${k}`} className="min-w-0 flex-1" value={onBt ? `${BT}${bt!.id}` : s[k] ?? ""}
            onChange={(e) => { const v = e.target.value; if (k === "receipt" && v.startsWith(BT)) chooseBluetooth(Number(v.slice(BT.length))); else void choose(k, v || null); }}>
            <option value="">{t("Ask every time")}</option>
            {missing && <option value={s[k]!}>{t("{name} (not on this computer)", { name: s[k]! })}</option>}
            {s.printers.map((x) => <option key={x.name} value={x.name}>{x.label}</option>)}
            {k === "receipt" && bluetooth.map((x) => <option key={`${BT}${x.id}`} value={`${BT}${x.id}`}>{t("{name} (Bluetooth)", { name: x.name })}</option>)}
          </Select>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void test(k)}>{t("Test print")}</Button>
        </div>
        <NoteLine note={note[k] ?? null} />
        {k === "receipt" && gone && !bt && <p className="mt-1 text-[12.5px] text-red-700">{t("The printer chosen here is no longer set up. Choose another.")}</p>}
        {onBt && <div className="mt-2"><BluetoothPrinterPicker printerId={bt!.id} printerName={bt!.name} />
          <p className="mt-1 text-[12.5px] text-ink-soft">{t("The tablet or PC this Bluetooth printer is paired with prints it, so keep the Quikpair app open there.")}</p></div>}
      </div>
    );
  };
  return (
    <div>
      <p className="text-[13px] text-ink-soft">{t("Saved on this computer only.")}</p>
      {row("receipt", t("Receipts (80 mm)"))}
      {row("document", t("A4 invoices and reports"))}
    </div>
  );
}

function BrowserPanel({ businessId, printers, chosen, gone, android }: CounterPrinterProps & { android: boolean }) {
  const t = useT();
  const router = useRouter();
  const [id, setId] = useState(chosen?.id ?? 0);
  const [note, setNote] = useState<Note>(null);
  const [busy, setBusy] = useState(false);
  const ask = android ? t("None: tap Print for each bill") : t("Ask every time (print dialog)");
  const picked = printers.find((x) => x.id === id);
  const test = async () => {
    const p = picked;
    if (!p) return;
    setBusy(true); setNote({ ok: true, text: t("Sending…") });
    const r = await testOnCounterPrinter(p);
    setNote(r.ok ? { ok: true, text: t("Printed") } : { ok: false, text: t(r.reason) });
    setBusy(false);
  };
  return (
    <div>
      <p className="text-[13px] text-ink-soft">{android ? t("Saved on this tablet only.") : t("Saved in this browser only.")}</p>
      {gone && !id && <p className="mt-2 text-[13px] text-red-700">{t("The printer chosen here is no longer set up. Choose another.")}</p>}
      <label className="mb-1 mt-3 block text-[13px] font-semibold" htmlFor="counter-printer">{t("Receipts (80 mm)")}</label>
      <div className="flex gap-2">
        <Select id="counter-printer" className="min-w-0 flex-1" value={id} onChange={(e) => { const v = Number(e.target.value); setId(v); setNote(null); setDevicePref("printer", printerCookie(businessId, v || null)); router.refresh(); }}>
          <option value={0}>{ask}</option>
          {printers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        {id > 0 && <Button type="button" variant="secondary" disabled={busy} onClick={() => void test()}>{t("Test print")}</Button>}
      </div>
      <NoteLine note={note} />
      {picked?.bluetooth && android && <div className="mt-3"><BluetoothPrinterPicker printerId={picked.id} printerName={picked.name} /></div>}
      <p className="mt-3 text-[12.5px] text-ink-soft">{picked?.bluetooth
        ? t("The tablet or PC this Bluetooth printer is paired with prints it, so keep the Quikpair app open there.")
        : printers.length
        ? t("The shop PC prints it, so the Quikpair app must be open there.")
        : t("No receipt printer is set up. Add a network or Bluetooth printer in Settings › Printers.")}{!android && ` ${t("For a USB printer, use the Quikpair app on this computer.")}`}</p>
    </div>
  );
}

export function CounterPrinterModal({ onClose, ...p }: CounterPrinterProps & { onClose: () => void }) {
  const t = useT();
  return <Modal title={t("Printer for this counter")} onClose={onClose} top><CounterPrinterPanel {...p} /></Modal>;
}

/** The line that opens the panel says which printer it is now. */
export function useCounterPrinterLabel(chosen: CounterPrinter | null): string {
  const t = useT();
  const kind = useDeviceKind();
  return (kind === "desktop" && !chosen?.bluetooth) || kind === "old-desktop" ? t("Receipts and A4 on this computer") : chosen?.name ?? t("Not chosen");
}

/** "Receipt not printed": over the counter, when the network printer did not print a bill's receipt. */
export function NotPrintedAlert() {
  const t = useT();
  const f = useSyncExternalStore(subscribeNotPrinted, notPrinted, () => null);
  if (!f) return null;
  return (
    // it arrives a few seconds after the bill, so over whatever is open by then: the done sheets are z-210
    <div className="relative z-[230]"><Modal title={t("Receipt not printed")} onClose={closeNotPrinted} width="w-[420px]" top>
      <p className="text-[14px]"><b>{t("The bill is saved.")}</b> {t(f.reason)}</p>
      <p className="mt-1 text-[13px] text-ink-soft">{f.printer}</p>
      {f.maybe && <p className="mt-2 text-[13.5px] text-red-700">{t("It may still come out. Look at the printer before you print again.")}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button type="button" className="h-11 flex-1" onClick={retryNotPrinted}>{t("Try again")}</Button>
        {!isAndroidApp() && <Button type="button" variant="secondary" className="h-11 flex-1" onClick={printHereInstead}>{t("Print here instead")}</Button>}
      </div>
    </Modal></div>
  );
}
