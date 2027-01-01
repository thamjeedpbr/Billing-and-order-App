"use client";
import { useEffect, useState, useTransition } from "react";
import { Alert, Button, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import type { LabelEl } from "@/lib/labels";
import type { ActionResult } from "@/lib/validation/common";
import type { GlyphWire } from "@/lib/print/bitmap";
import { labelPayloadBytes } from "@/lib/print/label";
import { loadGlyphFonts, renderGlyphs } from "@/lib/print/glyph-render";
import {
  BAUD_RATES, NO_LOCAL_PRINT, chooseDevice, forgetDevice, localPrintSupported, savedDevice, serialSupported, usbSupported, writeToDevice, type SavedDevice,
} from "@/lib/print/local-device";
import { labelJobStatusAction } from "@/app/(app)/products/labels/actions";
import { saveBlob } from "@/lib/download";
import { BluetoothPrinterPicker } from "./BluetoothPrinting";

/**
 * "Print to label printer" (modules/products.md §Labels › Label printers) — used by Products › Print labels, the
 * used-phone price tag and the repair sticker. A network printer gets a queued job (the shop PC sends it), a Bluetooth
 * one too (the tablet or PC it is paired with sends it, BluetoothPrinting.tsx); a printer
 * marked "USB on this computer" is written to by this browser (WebUSB / Web Serial, lib/print/local-device.ts); any
 * printer's commands can be saved as a .prn file. Lines in other scripts are drawn here as pictures at the printer's
 * dpi (lib/print/glyph-render.ts) and sent with the request.
 */
export type LabelPrinterOption = { id: number; name: string; profile: string; dpi: number; connection: string; /** takes a queued job: a network address, or Bluetooth */ queued: boolean };
export type LabelSendResult = { jobId: number | null; commands: string | null; fileName: string | null; labels: number; skippedLines: number };
export type LabelSend = (a: { printerId: number; glyphs: GlyphWire[]; download: boolean }) => Promise<ActionResult<LabelSendResult>>;

export function saveCommandsFile(name: string, commands: string) {
  saveBlob(new Blob([labelPayloadBytes(commands) as BlobPart], { type: "application/octet-stream" }), name);
}

/** The device remembered for a "USB on this computer" printer, and whether this browser can reach one at all. */
export function useLocalDevice(printerId: number | null) {
  const [state, setState] = useState<{ supported: boolean; dev: SavedDevice | null }>({ supported: true, dev: null });
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- navigator / localStorage exist only in the browser, after mount
    setState({ supported: localPrintSupported(), dev: printerId ? savedDevice(printerId) : null });
  }, [printerId]);
  const choose = async (via: "usb" | "serial", baud?: number) => {
    if (!printerId) return null;
    const d = await chooseDevice(printerId, via, baud);
    setState((s) => ({ ...s, dev: d }));
    return d;
  };
  const forget = () => { if (printerId) forgetDevice(printerId); setState((s) => ({ ...s, dev: null })); };
  return { ...state, choose, forget };
}

/**
 * Send commands to the printer's USB / serial device. Call from a click: with no device remembered yet, the browser's
 * picker opens first (USB if it can, else a COM port), before any waiting.
 */
export async function sendToLocalPrinter(local: ReturnType<typeof useLocalDevice>, getCommands: () => Promise<string | null>) {
  if (!local.supported) throw new Error(NO_LOCAL_PRINT);
  const dev = local.dev ?? (await local.choose(usbSupported() ? "usb" : "serial"));
  if (!dev) return false;
  const commands = await getCommands();
  if (commands == null) return false;
  await writeToDevice(dev, labelPayloadBytes(commands));
  return true;
}

/** Device line for a "USB on this computer" printer: what is chosen, Change (USB / COM port), Forget. */
export function LocalDeviceControls({ local }: { local: ReturnType<typeof useLocalDevice> }) {
  const [baud, setBaud] = useState<number>(9600);
  if (!local.supported) return <p className="mt-1 text-[11.5px] text-amber-800">{NO_LOCAL_PRINT}</p>;
  const pick = (via: "usb" | "serial") => { local.choose(via, baud).catch((e: Error) => { if (e.message !== "No printer was picked" && !/No device selected|cancel/i.test(e.message)) toast(e.message, "error"); }); };
  const link = "font-semibold text-accent hover:underline";
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-ink-soft">
      <span>{local.dev ? <>On this computer: <b className="text-ink">{local.dev.name}</b>{local.dev.via === "serial" ? ` · ${local.dev.baudRate} baud` : ""}</> : "No device chosen yet — Print asks you to pick it."}</span>
      {usbSupported() && <button type="button" className={link} onClick={() => pick("usb")}>{local.dev ? "Change: USB" : "Choose USB printer"}</button>}
      {serialSupported() && <span className="inline-flex items-center gap-1"><button type="button" className={link} onClick={() => pick("serial")}>{local.dev ? "Change: COM port" : "Choose COM port"}</button>
        <select value={baud} onChange={(e) => setBaud(Number(e.target.value))} className="h-[22px] rounded border border-line bg-white px-1 text-[11px]" aria-label="COM port speed (baud)">{BAUD_RATES.map((b) => <option key={b} value={b}>{b}</option>)}</select></span>}
      {local.dev && <button type="button" className={link} onClick={local.forget}>Forget</button>}
    </div>
  );
}

export function LabelPrinterBox({ printers, blocked, texts, send }: { printers: LabelPrinterOption[]; blocked?: string | null; texts: () => LabelEl[]; send: LabelSend }) {
  const [printerId, setPrinterId] = useState<number | null>(printers[0]?.id ?? null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const printer = printers.find((p) => p.id === printerId) ?? null;
  const local = useLocalDevice(printer?.connection === "usb_local" ? printer.id : null);
  if (!printers.length || !printer) return null;
  const isLocal = printer.connection === "usb_local";
  const isBluetooth = printer.connection === "bluetooth";
  const canPrint = !blocked && (isLocal ? local.supported : printer.queued);
  const glyphs = () => renderGlyphs(texts(), printer.dpi);
  const skipped = (n: number) => setNote(n ? `${n} line${n === 1 ? " was" : "s were"} left out: this browser could not draw ${n === 1 ? "it" : "them"} for the label printer. Use Print (browser) for the full label.` : null);

  const run = async (download: boolean) => {
    await loadGlyphFonts(texts());
    const r = await send({ printerId: printer.id, glyphs: glyphs(), download });
    if (!r.ok) { toast(r.error.fieldErrors ? Object.values(r.error.fieldErrors)[0]?.[0] ?? r.error.message : r.error.message, "error"); return null; }
    skipped(r.data.skippedLines);
    return r.data;
  };
  const print = () => {
    if (blocked) { toast(blocked, "error"); return; }
    setNote(null);
    if (isLocal) {
      let labels = 0;
      // the device picker (first time) must open straight from the click, before any waiting
      const go = sendToLocalPrinter(local, async () => { const d = await run(true); labels = d?.labels ?? 0; return d?.commands ?? null; });
      start(async () => {
        try { if (await go) toast(`${labels} label${labels === 1 ? "" : "s"} sent to ${printer.name}`); }
        catch (e) { const m = (e as Error).message; if (m !== "No printer was picked" && !/No device selected/i.test(m)) toast(m, "error"); }
      });
      return;
    }
    start(async () => {
      const d = await run(false);
      if (!d?.jobId) return;
      toast(`${d.labels} label${d.labels === 1 ? "" : "s"} sent to ${printer.name}`);
      if (isBluetooth) window.dispatchEvent(new Event("bt-printers")); // held by this very device: print now, not at its next round
      // reaching a Bluetooth printer that is off takes up to 30 s
      for (let i = 0; i < (isBluetooth ? 24 : 8); i++) {
        await new Promise((ok) => setTimeout(ok, 1500));
        const s = await labelJobStatusAction({ jobId: d.jobId });
        if (!s.ok || s.data.status === "printed") return;
        if (s.data.status === "failed" && s.data.error) { toast(`${printer.name}: ${s.data.error}`, "error"); return; }
      }
      toast(`${printer.name} has not taken the labels yet — ${isBluetooth ? "is the Quikpair app open on the tablet or PC it is paired with?" : "is the shop PC (desktop app) running?"}`, "info");
    });
  };
  const download = () => {
    if (blocked) { toast(blocked, "error"); return; }
    start(async () => { const d = await run(true); if (d?.commands) saveCommandsFile(d.fileName ?? "labels.prn", d.commands); });
  };

  return (
    <div className="rounded border border-line p-2">
      <div className="mb-1 text-[12px] font-semibold text-ink-soft">Label printer</div>
      <div className="flex gap-1.5">
        <Select value={printerId ?? ""} onChange={(e) => setPrinterId(Number(e.target.value))} aria-label="Label printer" className="min-w-0 flex-1">
          {printers.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.profile.toUpperCase()}{p.connection === "usb_local" ? " · USB" : p.connection === "bluetooth" ? " · Bluetooth" : ""})</option>)}
        </Select>
        <Button type="button" variant="money" onClick={print} disabled={busy || !canPrint}
          title={isLocal ? (local.supported ? "Sent by this browser to the printer plugged into this computer" : NO_LOCAL_PRINT) : !printer.queued ? "This printer has no network address — use Download .prn" : undefined}>Print on it</Button>
        <Button type="button" variant="secondary" onClick={download} disabled={busy || !!blocked} title="The printer's commands as a file">Download .prn</Button>
      </div>
      {isLocal && <LocalDeviceControls local={local} />}
      {isBluetooth && <div className="mt-1.5"><BluetoothPrinterPicker key={printer.id} printerId={printer.id} printerName={printer.name} /></div>}
      {!isLocal && !printer.queued && <p className="mt-1 text-[11.5px] text-ink-soft">This printer has no network address. Set its IP — or, if it is plugged into this computer, set its connection to &quot;USB on this computer&quot; (Settings › Printers). Download .prn works meanwhile.</p>}
      {blocked && <p className="mt-1 text-[11.5px] text-ink-soft">{blocked}</p>}
      {note && <div className="mt-1"><Alert tone="info">{note}</Alert></div>}
    </div>
  );
}
