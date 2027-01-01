"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { desktop, type BluetoothDevice } from "@/lib/desktop";
import { ackBluetoothPrintAction, claimBluetoothPrintsAction } from "@/lib/services/kitchen-actions";

/**
 * Bluetooth printers (kitchen-orders.md §3, "Bluetooth"). A printer set to Bluetooth in Settings › Printers is printed
 * by the device it is paired with: on that tablet or PC, "Use on this device" picks the paired printer, and this
 * device then collects that printer's tickets every few seconds while the app is open (any screen, or the station
 * screen) and sends them over Bluetooth. Which paired printer is used is remembered on this device (this app's
 * storage, per printer). Android app and the Windows app only — a browser has no Bluetooth printing.
 */
const KEY = "btPrinter.";
type Held = { printerId: number; device: BluetoothDevice };

export function heldBluetoothPrinters(): Held[] {
  const out: Held[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(KEY)) continue;
      const id = Number(k.slice(KEY.length));
      const d = JSON.parse(localStorage.getItem(k) ?? "null") as BluetoothDevice | null;
      if (id > 0 && d?.id) out.push({ printerId: id, device: d });
    }
  } catch { /* storage blocked */ }
  return out;
}
export const heldDevice = (printerId: number): BluetoothDevice | null => heldBluetoothPrinters().find((h) => h.printerId === printerId)?.device ?? null;
function hold(printerId: number, d: BluetoothDevice | null) {
  try { if (d) localStorage.setItem(KEY + printerId, JSON.stringify(d)); else localStorage.removeItem(KEY + printerId); } catch { /* storage blocked */ }
  window.dispatchEvent(new Event("bt-printers"));
}

/** Can this device print to Bluetooth printers at all (the Android app / Windows app, new enough)? */
export function useBluetooth() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const f = () => setOn(!!desktop()?.bluetooth);
    f(); window.addEventListener("bt-printers", f); return () => window.removeEventListener("bt-printers", f);
  }, []);
  return on;
}

/**
 * The background printer: mounted on every app screen and on the station screen. Nothing happens on a device that
 * holds no Bluetooth printer. `stationId`: a station screen unlocked with its PIN (no signed-in user).
 */
export function BluetoothPrinting({ stationId }: { stationId?: number }) {
  useEffect(() => {
    let stopped = false, busy = false;
    const round = async () => {
      // looked up each round: a browser (no bridge) does nothing; nothing is asked of the server until a printer is held
      const bt = desktop()?.bluetooth;
      if (!bt || stopped || busy || document.visibilityState === "hidden") return;
      const held = heldBluetoothPrinters();
      if (!held.length) return;
      busy = true;
      try {
        const r = await claimBluetoothPrintsAction({ printerIds: held.map((h) => h.printerId), stationId: stationId ?? null });
        if (!r.ok || !r.data) return;
        for (const j of r.data) {
          const d = held.find((h) => h.printerId === j.printerId)?.device;
          const w = d ? await bt.write(d.id, j.data).catch((e: unknown) => ({ ok: false, error: String(e) })) : { ok: false, error: "This device no longer holds that printer" };
          await ackBluetoothPrintAction({ jobId: j.id, ok: w.ok, error: w.ok ? null : (w.error ?? "Could not print").slice(0, 500), stationId: stationId ?? null });
        }
      } catch { /* offline for a moment: the next round */ } finally { busy = false; }
    };
    const t = setInterval(() => void round(), 3000);
    const now = () => void round();
    window.addEventListener("bt-printers", now);
    document.addEventListener("visibilitychange", now);
    void round();
    return () => { stopped = true; clearInterval(t); window.removeEventListener("bt-printers", now); document.removeEventListener("visibilitychange", now); };
  }, [stationId]);
  return null;
}

/** "Use on this device" for one Bluetooth printer: pick it from the devices paired with this tablet / PC. */
export function BluetoothPrinterPicker({ printerId, printerName, dark }: { printerId: number; printerName: string; dark?: boolean }) {
  const supported = useBluetooth();
  const [held, setHeld] = useState<BluetoothDevice | null>(null);
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<BluetoothDevice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const f = () => setHeld(heldDevice(printerId));
    f(); window.addEventListener("bt-printers", f); return () => window.removeEventListener("bt-printers", f);
  }, [printerId]);
  if (!supported) return dark ? null : <span className="text-[11.5px] text-ink-soft">Printed by the tablet or PC it&apos;s paired with — open this screen in the Android or Windows app there to choose it.</span>;

  const load = async () => {
    setOpen(true); setList(null); setError(null);
    const r = await desktop()!.bluetooth!.list().catch((e: unknown) => ({ ok: false as const, error: String(e) }));
    if (r.ok) setList(r.devices); else setError(r.error);
  };
  const btn = dark ? "h-10 rounded-lg border border-zinc-700 bg-zinc-800 px-3 text-xs font-semibold text-zinc-100 hover:bg-zinc-700" : "";
  return (
    <>
      {dark
        ? <button onClick={() => void load()} className={btn} title={held ? `${printerName} prints on ${held.name}` : `Choose the Bluetooth printer for ${printerName}`}>🖨 {held ? held.name : "Connect printer"}</button>
        : <span className="inline-flex items-center gap-2 text-[12px]">{held ? <span>This device prints it on <b>{held.name}</b></span> : <span className="text-ink-soft">Not printed by this device</span>}
            <Button variant="secondary" onClick={() => void load()}>{held ? "Change" : "Use on this device"}</Button></span>}
      {open && (
        <Modal title={`Bluetooth printer for ${printerName}`} onClose={() => setOpen(false)}>
          <p className="mb-3 text-[13px] text-ink-soft">Pair the printer first in this device&apos;s Bluetooth settings (its PIN is often 0000 or 1234), then pick it here. This device then prints everything sent to {printerName} while the app is open.</p>
          {error && <p className="mb-3 text-[13px] font-medium text-red-600">{error}</p>}
          {!list && !error && <p className="text-[13px] text-ink-soft">Looking for paired devices…</p>}
          {list && list.length === 0 && <p className="text-[13px] text-ink-soft">No paired Bluetooth printers. Pair it in the Bluetooth settings, then open this again.</p>}
          {list && list.length > 0 && <div className="grid gap-1.5">{list.map((d) => (
            <button key={d.id} onClick={() => { hold(printerId, d); setOpen(false); }} className={`flex items-center justify-between rounded-lg border px-3 py-2.5 text-left text-[14px] hover:bg-zebra ${held?.id === d.id ? "border-blue-600 bg-blue-50" : "border-line"}`}>
              <span className="font-medium">{d.name}</span><span className="text-[11.5px] text-ink-soft">{d.id}</span>
            </button>
          ))}</div>}
          <div className="mt-4 flex justify-between gap-2">
            {held ? <Button variant="ghost" onClick={() => { hold(printerId, null); setOpen(false); }}>Stop printing here</Button> : <span />}
            <Button variant="secondary" onClick={() => void load()}>Look again</Button>
          </div>
        </Modal>
      )}
    </>
  );
}
