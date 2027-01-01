/**
 * The Windows / Mac app (desktop/, docs/18-desktop-offline.md) exposes `window.desktop`; the Android tablet app
 * (android/, docs/23-android-app.md) exposes `window.BillingAndroid`, adapted here to the same shape. In a browser both
 * are undefined. Client-side only.
 */
export type HostCheck = { ok: true; ms: number; hub: boolean; pc: string | null } | { ok: false; error: string };
type DesktopBridge = {
  isDesktop: true; platform: string;
  /** `ask`: the system's print dialog this once, whatever printer is chosen (newer desktop apps — those with `printers`). */
  print: (kind: "receipt" | "document", o?: { ask?: boolean }) => Promise<{ ok: boolean; error?: string }>;
  /** Android app, newer versions, on the website only: new orders with the app closed. */
  androidPush?: AndroidPush;
  /** Windows / Mac app, newer versions: a system notification for a new order while the window is not in front. */
  orderAlert?: (v: { title: string; body: string }) => Promise<boolean>;
  /** Windows / Mac app, newer versions: "Printer for this counter" — the same choice as the app's Printers menu. */
  printers?: PrintersBridge;
  /** The company's shop PC list, handed to the shell while online so it knows where to go offline (docs/18 §7d). Older apps lack it. */
  rememberHosts?: (v: { business: string; name: string; enabled: boolean; hosts: Array<{ name: string; address: string; port: number }> }) => Promise<boolean>;
  /** Can this PC reach that shop PC right now, and does it hold this business? (Settings › Business) */
  checkHost?: (h: { address: string; port: number; business: string | null }) => Promise<HostCheck>;
  /** Look for this business's shop PC(s) on this PC's Wi-Fi — a few seconds. */
  findHosts?: (v: { business: string | null; ports: number[] }) => Promise<Array<{ name: string; address: string; port: number; ms: number }>>;
  /** Android only: how this tablet is connected (Online / a shop PC), and the screen to change it (docs/23). */
  connection?: () => { mode: "online" | "host"; label: string } | null;
  changeConnection?: () => void;
  /**
   * Bluetooth printers paired with this device (kitchen-orders.md §3, "Bluetooth"): Android — the tablet's paired
   * devices; Windows — the Bluetooth COM ports. `write` sends printer-ready bytes (base64). Newer apps only.
   */
  bluetooth?: BluetoothBridge;
  /** Windows / Mac app, newer versions: the AI chat panel beside the page (docs/26 › AI button, desktop/src/ai-panel.ts). */
  aiPanel?: AiPanelBridge;
  /** Windows / Mac app, newer versions, on the shop PC itself: Settings › Shop PC (docs/18 §7h, desktop/src/hub-probe.ts). */
  hub?: {
    /** Run the PC checks again now (sleep, firewall, network, discovery); true once hub-status.json is rewritten. */
    check: () => Promise<boolean>;
    /** Windows: add the firewall rule that lets the Wi-Fi reach this app (Windows asks for permission). */
    fixFirewall: () => Promise<{ ok: boolean; error?: string }>;
    /** Sync with the website now. */
    syncNow: () => Promise<boolean>;
  };
  /** Windows / Mac app on this PC's own data, newer versions: Settings › Sync (docs/18 §7i). */
  sync?: {
    /** Run a sync with the website now; false where this PC doesn't sync. */
    now: () => Promise<boolean>;
  };
  /** Windows / Mac app on this PC's own data (setups A–C), newer versions: Settings › Backups (docs/38). */
  backup?: {
    now: () => Promise<{ ok: boolean; file?: string; error?: string }>;
    /** Restore from a file (the app asks which, and saves the current data first). */
    restore: () => Promise<boolean>;
    /** Restore a copy the app server fetched from a place (docs/38 §14); false = refused. Newer apps only. */
    restoreFile?: (file: string) => Promise<boolean>;
    /** get: this PC's backup folder · open: show it · change: choose another · pick: choose a folder to copy backups to. */
    folder: (op: "get" | "open" | "change" | "pick") => Promise<string | null>;
  };
  /** Windows / Mac app, a counter the shop PC turned off: back to the welcome screen to choose another setup. */
  changeSetup?: () => Promise<boolean>;
};
/** `receipt` / `document`: the chosen printer's name, null = ask every time. */
export type DesktopPrinters = { receipt: string | null; document: string | null; printers: Array<{ name: string; label: string }> };
export type PrintersBridge = {
  list: () => Promise<DesktopPrinters | null>;
  /** null when the app refused (the printer is not on this PC). */
  set: (kind: "receipt" | "document", name: string | null) => Promise<DesktopPrinters | null>;
  test: (kind: "receipt" | "document") => Promise<{ ok: boolean; error?: string }>;
};
export type AiRect = { x: number; y: number; width: number; height: number };
export type AiPanelBridge = {
  /** Show that chat website laid over `bounds` (CSS pixels of the page; null = where it was). `reset` = start a new chat. */
  show: (v: { key: string; url: string; bounds: AiRect | null; reset?: boolean }) => Promise<boolean>;
  hide: () => Promise<boolean>;
  /**
   * Newer desktop apps: open the sign-in link the user copied from the chat site's email in that chat's panel, so
   * the sign-in finishes in the app, not in the browser their mail opens. The app reads the clipboard itself.
   */
  pasteLink?: (v: { key: string; url: string }) => Promise<{ ok: true } | { ok: false; error: "no-link" | "not-shown" }>;
  /** Open the chat's own website in the system browser. */
  external: (url: string) => Promise<boolean>;
};
export type BluetoothDevice = { id: string; name: string };
export type BluetoothBridge = {
  list: () => Promise<{ ok: true; devices: BluetoothDevice[] } | { ok: false; error: string }>;
  write: (device: string, base64: string) => Promise<{ ok: boolean; error?: string }>;
};
/** Which Firebase project the Android app listens to (lib/fcm.ts FirebaseApp). */
export type AndroidPushConfig = { projectId: string; appId: string; apiKey: string; senderId: string };
export type AndroidPush = {
  /** `address`: where messages for this tablet go now; `kept`: the one the website was last given. */
  state: () => Promise<{ allowed: boolean; address: string | null; kept: string | null }>;
  /** Asks for the notification permission when needed. `blocked` = not allowed; `google` = no Google Play services, or no internet. */
  on: (c: AndroidPushConfig) => Promise<{ ok: true; address: string } | { ok: false; error: "blocked" | "google" | "restart" }>;
  keep: (address: string | null) => Promise<unknown>;
};
/** What the Android app puts on the page (MainActivity.Bridge): plain strings; slow calls answer through __billingAndroid.done. */
type AndroidBridge = { rememberHosts: (json: string) => boolean; request: (id: number, op: string, json: string) => void; version: () => string;
  /** Newer apps only. */ connection?: () => string; changeConnection?: () => void; hasBluetooth?: () => boolean; hasPush?: () => boolean;
  /** Newer apps only: write a file the page made to the tablet's Downloads folder (lib/download.ts). False when it couldn't. */
  saveFile?: (name: string, mime: string, base64: string) => boolean };
declare global { interface Window { desktop?: DesktopBridge; BillingAndroid?: AndroidBridge; __billingAndroid?: { done: (id: number, json: string) => void } } }

let android: DesktopBridge | undefined;
function fromAndroid(a: AndroidBridge): DesktopBridge {
  const waiting = new Map<number, (v: unknown) => void>();
  let next = 1;
  window.__billingAndroid = { done: (id, json) => { const r = waiting.get(id); waiting.delete(id); r?.(JSON.parse(json)); } };
  const ask = <T,>(op: string, v: unknown) => new Promise<T>((resolve) => { const id = next++; waiting.set(id, resolve as (v: unknown) => void); a.request(id, op, JSON.stringify(v)); });
  return {
    isDesktop: true, platform: "android",
    print: (kind) => ask("print", { kind }),
    rememberHosts: async (v) => a.rememberHosts(JSON.stringify(v)),
    checkHost: (h) => ask("checkHost", h),
    findHosts: (v) => ask("findHosts", v),
    ...(a.connection && a.changeConnection ? {
      connection: () => { try { const c = JSON.parse(a.connection!()) as { mode?: string; label?: string }; return c.mode ? { mode: c.mode === "host" ? "host" : "online", label: c.label ?? "" } : null; } catch { return null; } },
      changeConnection: () => a.changeConnection!(),
    } : {}),
    ...(a.hasPush?.() ? { androidPush: {
      state: () => ask("pushState", {}), on: (c) => ask("pushOn", c), keep: (address) => ask("pushKeep", { address }),
    } satisfies AndroidPush } : {}),
    ...(a.hasBluetooth?.() ? { bluetooth: {
      list: () => ask("btList", {}),
      write: (device: string, data: string) => ask("btWrite", { device, data }),
    } satisfies BluetoothBridge } : {}),
  };
}

export const desktop = (): DesktopBridge | undefined => {
  if (typeof window === "undefined") return undefined;
  if (window.desktop) return window.desktop;
  if (window.BillingAndroid) return (android ??= fromAndroid(window.BillingAndroid));
  return undefined;
};

/** Fired on the window once the app has printed the page (a browser has its own `afterprint`). */
export const APP_PRINTED = "app:printed";

/**
 * Print this page. In the desktop app a receipt / document goes straight to the printer chosen for it (Printers menu),
 * with the system dialog only when none is chosen; on the Android app it is Android's print screen; in a browser it is
 * the usual print dialog.
 */
export async function printPage(kind: "receipt" | "document" = "document", o?: { ask?: boolean }): Promise<{ ok: boolean; error?: string }> {
  // web fonts first — the new riyal / dirham signs come from our own font (lib/currency-signs.ts), fetched only once
  // the page shows one; a silent desktop print right after the page opens would otherwise print an empty box
  await Promise.race([document.fonts?.ready, new Promise((r) => setTimeout(r, 3000))]).catch(() => undefined);
  const d = desktop();
  if (d) {
    const r = await d.print(kind, o).catch((e: unknown) => ({ ok: false, error: String(e) }));
    if (r.ok) window.dispatchEvent?.(new Event(APP_PRINTED));
    return r;
  }
  window.print();
  return { ok: true };
}

/** The Windows / Mac app: a page it opens gets its own window, which can print silently and close itself. */
export const isDesktopApp = () => { const d = desktop(); return !!d && d.platform !== "android"; };
/** The Android tablet app: one screen only, so opening a receipt replaces the screen the user is on. */
export const isAndroidApp = () => desktop()?.platform === "android";
