/**
 * BROWSER ONLY. A label printer plugged into THIS computer (Settings › Printers, connection "USB on this computer"):
 * the browser writes the TSPL / ZPL bytes to it itself — WebUSB (`navigator.usb`, the printer's bulk OUT endpoint) or
 * Web Serial (`navigator.serial`, a COM port). Chrome / Edge on a desktop, over https or localhost; elsewhere these
 * are missing and the screens offer Download .prn instead. The device picked for a printer is remembered in this
 * browser (localStorage, per printer id); the browser itself remembers the permission.
 */

// ---- the bits of WebUSB / Web Serial used here (not in TypeScript's DOM types) ----
type UsbEndpoint = { endpointNumber: number; direction: "in" | "out"; type: "bulk" | "interrupt" | "isochronous" };
type UsbInterface = { interfaceNumber: number; alternates: Array<{ endpoints: UsbEndpoint[] }> };
type UsbDevice = {
  vendorId: number; productId: number; serialNumber?: string | null; productName?: string | null; opened: boolean;
  configuration: { interfaces: UsbInterface[] } | null;
  open(): Promise<void>; close(): Promise<void>; selectConfiguration(n: number): Promise<void>;
  claimInterface(n: number): Promise<void>; releaseInterface(n: number): Promise<void>;
  transferOut(ep: number, data: BufferSource): Promise<{ status: string }>;
};
type Usb = { requestDevice(o: { filters: object[] }): Promise<UsbDevice>; getDevices(): Promise<UsbDevice[]> };
type SerialPort = {
  getInfo(): { usbVendorId?: number; usbProductId?: number };
  open(o: { baudRate: number }): Promise<void>; close(): Promise<void>;
  writable: WritableStream<Uint8Array> | null;
};
type Serial = { requestPort(o?: object): Promise<SerialPort>; getPorts(): Promise<SerialPort[]> };
const nav = () => (typeof navigator === "undefined" ? null : (navigator as unknown as { usb?: Usb; serial?: Serial }));

export const usbSupported = () => !!nav()?.usb;
export const serialSupported = () => !!nav()?.serial;
export const localPrintSupported = () => usbSupported() || serialSupported();
/** Shown where a "USB on this computer" printer can't be reached from this browser. */
export const NO_LOCAL_PRINT = "This browser can't send to a USB label printer. Open this page in Chrome or Edge on the computer the printer is plugged into — or use Download .prn.";

export const BAUD_RATES = [9600, 19200, 38400, 57600, 115200] as const;
export type SavedDevice =
  | { via: "usb"; vendorId: number; productId: number; serialNumber: string | null; name: string }
  | { via: "serial"; usbVendorId: number | null; usbProductId: number | null; baudRate: number; name: string };

const storeKey = (printerId: number) => `labelPrinter.device.${printerId}`;
export function savedDevice(printerId: number): SavedDevice | null {
  try { const v = JSON.parse(localStorage.getItem(storeKey(printerId)) ?? "null") as SavedDevice | null; return v && (v.via === "usb" || v.via === "serial") ? v : null; } catch { return null; }
}
export function forgetDevice(printerId: number) { try { localStorage.removeItem(storeKey(printerId)); } catch { /* storage blocked */ } }
function remember(printerId: number, d: SavedDevice) { try { localStorage.setItem(storeKey(printerId), JSON.stringify(d)); } catch { /* storage blocked: asked again next time */ } }

const hex4 = (n: number) => n.toString(16).padStart(4, "0");

/** Ask the browser to pick the printer — call straight from a click (the browser insists). Remembered for this printer. */
export async function chooseDevice(printerId: number, via: "usb" | "serial", baudRate = 9600): Promise<SavedDevice> {
  const n = nav();
  if (via === "usb") {
    if (!n?.usb) throw new Error(NO_LOCAL_PRINT);
    const d = await n.usb.requestDevice({ filters: [] });
    const saved: SavedDevice = { via: "usb", vendorId: d.vendorId, productId: d.productId, serialNumber: d.serialNumber ?? null, name: d.productName || `USB ${hex4(d.vendorId)}:${hex4(d.productId)}` };
    remember(printerId, saved);
    return saved;
  }
  if (!n?.serial) throw new Error(NO_LOCAL_PRINT);
  const p = await n.serial.requestPort();
  const info = p.getInfo();
  const saved: SavedDevice = { via: "serial", usbVendorId: info.usbVendorId ?? null, usbProductId: info.usbProductId ?? null, baudRate, name: info.usbVendorId != null ? `COM port ${hex4(info.usbVendorId)}:${hex4(info.usbProductId ?? 0)}` : "COM port" };
  remember(printerId, saved);
  return saved;
}

/** A plain message for what went wrong talking to the device. */
function deviceError(e: unknown): Error {
  const err = e as { name?: string; message?: string };
  if (err?.name === "NotFoundError") return new Error("No printer was picked");
  if (["SecurityError", "NetworkError", "InvalidStateError"].includes(err?.name ?? "") || /access denied|unable to claim|claim interface|failed to open/i.test(err?.message ?? "")) {
    return new Error("The computer would not let the browser open the printer — another program or the printer's own driver is using it. On Windows, Direct USB needs the WinUSB driver (Zadig), or set the printer up as a COM port and choose it as Serial. On a Mac, remove it from Printers & Scanners and plug it in again. Or use Download .prn.");
  }
  return new Error(err?.message || "Could not send to the printer");
}

/** Send bytes to the device remembered for this printer. */
export async function writeToDevice(saved: SavedDevice, bytes: Uint8Array): Promise<void> {
  const n = nav();
  if (saved.via === "usb") {
    if (!n?.usb) throw new Error(NO_LOCAL_PRINT);
    const all = await n.usb.getDevices();
    const d = all.find((x) => x.vendorId === saved.vendorId && x.productId === saved.productId && (saved.serialNumber == null || x.serialNumber === saved.serialNumber))
      ?? all.find((x) => x.vendorId === saved.vendorId && x.productId === saved.productId);
    if (!d) throw new Error(`${saved.name} is not plugged in (or this browser forgot it) — plug it in, or choose the device again`);
    let iface: number | null = null;
    try {
      if (!d.opened) await d.open();
      if (!d.configuration) await d.selectConfiguration(1);
      let ep: number | null = null;
      for (const i of d.configuration?.interfaces ?? []) {
        for (const alt of i.alternates) { const o = alt.endpoints.find((x) => x.direction === "out" && x.type === "bulk"); if (o) { iface = i.interfaceNumber; ep = o.endpointNumber; break; } }
        if (ep != null) break;
      }
      if (iface == null || ep == null) throw new Error("That USB device has no printer output — choose the label printer itself");
      await d.claimInterface(iface);
      for (let i = 0; i < bytes.length; i += 16384) await d.transferOut(ep, bytes.slice(i, i + 16384));
    } catch (e) {
      throw deviceError(e);
    } finally {
      if (iface != null) await d.releaseInterface(iface).catch(() => {});
      await d.close().catch(() => {});
    }
    return;
  }
  if (!n?.serial) throw new Error(NO_LOCAL_PRINT);
  const ports = await n.serial.getPorts();
  const p = ports.find((x) => { const i = x.getInfo(); return saved.usbVendorId == null || (i.usbVendorId === saved.usbVendorId && i.usbProductId === saved.usbProductId); });
  if (!p) throw new Error(`${saved.name} is not plugged in (or this browser forgot it) — plug it in, or choose the device again`);
  try {
    await p.open({ baudRate: saved.baudRate });
    const w = p.writable?.getWriter();
    if (!w) throw new Error("The COM port can't be written to");
    try { for (let i = 0; i < bytes.length; i += 4096) await w.write(bytes.slice(i, i + 4096)); } finally { w.releaseLock(); }
  } catch (e) {
    throw deviceError(e);
  } finally {
    await p.close().catch(() => {});
  }
}
