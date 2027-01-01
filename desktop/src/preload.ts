import { contextBridge, ipcRenderer } from "electron";

/**
 * The only thing the web app sees of the desktop shell: `window.desktop` (src/lib/desktop.ts on the web side). No Node,
 * no file system — printing goes through the main process, which picks the printer from the install's settings.
 */
contextBridge.exposeInMainWorld("desktop", {
  isDesktop: true,
  platform: process.platform,
  /** Print the current page: silently to the chosen receipt / document printer, or with the dialog when none is set. */
  print: (kind: "receipt" | "document", o?: { ask?: boolean }) => ipcRenderer.invoke("desktop:print", kind, o) as Promise<{ ok: boolean; error?: string }>,
  /** A new order rings: a system notification when this window is not in front; a click on it opens the window. */
  orderAlert: (v: { title: string; body: string }) => ipcRenderer.invoke("desktop:order-alert", v) as Promise<boolean>,
  /** "Printer for this counter": the printers installed on this PC, the ones chosen for receipts and A4, and a test page. */
  printers: {
    list: () => ipcRenderer.invoke("desktop:printers", { op: "list" }) as Promise<unknown>,
    set: (kind: "receipt" | "document", name: string | null) => ipcRenderer.invoke("desktop:printers", { op: "set", kind, name }) as Promise<unknown>,
    test: (kind: "receipt" | "document") => ipcRenderer.invoke("desktop:printers", { op: "test", kind }) as Promise<{ ok: boolean; error?: string }>,
  },
  /** Bluetooth printers paired with this PC (kitchen-orders.md §3): their ports, and one ticket's bytes (base64) to one. */
  bluetooth: {
    list: () => ipcRenderer.invoke("desktop:bt-list") as Promise<{ ok: true; devices: Array<{ id: string; name: string }> } | { ok: false; error: string }>,
    write: (device: string, data: string) => ipcRenderer.invoke("desktop:bt-write", { device, data }) as Promise<{ ok: boolean; error?: string }>,
  },
  /** The app's pages only: the AI chat website in a panel beside the page, laid over `bounds` (docs/26 › AI button). */
  aiPanel: {
    show: (v: { key: string; url: string; bounds: { x: number; y: number; width: number; height: number } | null; reset?: boolean }) => ipcRenderer.invoke("desktop:ai-panel", { op: "show", ...v }) as Promise<boolean>,
    hide: () => ipcRenderer.invoke("desktop:ai-panel", { op: "hide" }) as Promise<boolean>,
    external: (url: string) => ipcRenderer.invoke("desktop:ai-panel", { op: "external", url }) as Promise<boolean>,
    /** Open the sign-in link the user copied (from the chat site's email) in that chat's panel. */
    pasteLink: (v: { key: string; url: string }) => ipcRenderer.invoke("desktop:ai-panel", { op: "paste", ...v }) as Promise<{ ok: true } | { ok: false; error: "no-link" | "not-shown" }>,
  },
  /** The website only: the company's shop PC list, kept so this counter can switch to it offline (docs/18 §7d). */
  rememberHosts: (v: unknown) => ipcRenderer.invoke("desktop:remember-hosts", v) as Promise<boolean>,
  /** Can this PC reach that shop PC now, and does it hold this business? (Settings › Business) */
  checkHost: (h: { address: string; port: number; business: string | null }) => ipcRenderer.invoke("desktop:check-host", h) as Promise<{ ok: true; ms: number; hub: boolean; pc: string | null } | { ok: false; error: string }>,
  /** Look for this business's shop PC(s) on this PC's Wi-Fi (Settings › Business › Find). */
  findHosts: (v: { business: string | null; ports: number[] }) => ipcRenderer.invoke("desktop:find-hosts", v) as Promise<Array<{ name: string; address: string; port: number; ms: number }>>,
  /** Welcome screen only (the main process refuses anyone else): run on this PC (share: as the shop PC), or open the website. */
  chooseMode: (mode: "local" | "remote", opts?: { share?: boolean }) => ipcRenderer.invoke("desktop:choose-mode", mode, opts) as Promise<boolean>,
  /** Welcome screen: shop PCs already running on this Wi-Fi, and "use this PC as a counter of that one". */
  findShopPcs: () => ipcRenderer.invoke("desktop:find-shop-pcs") as Promise<Array<{ name: string; address: string; port: number; ms: number; business: string | null }>>,
  useShopPc: (h: { address: string; port: number; name?: string }) => ipcRenderer.invoke("desktop:use-shop-pc", h) as Promise<{ ok: boolean; error?: string }>,
  /** "Could not start" screen only: try again, open the logs folder, or stop everything and quit. */
  starting: (what: "retry" | "logs" | "quit") => ipcRenderer.invoke("desktop:starting", what) as Promise<boolean>,
  /** Companies window / "Which company?" start screen only (docs/39): the companies on this PC; open, add, rename, sync (§12). */
  companies: (op: { op: "list" } | { op: "open"; id: string } | { op: "add" } | { op: "sync" } | { op: "ask"; on: boolean } | { op: "rename"; id: string; name: string }) =>
    ipcRenderer.invoke("desktop:companies", op) as Promise<{ askAtStart: boolean; current: string; opening: boolean; syncing: boolean; companies: Array<{
      id: string; name: string; legacy: boolean; lastOpenedAt: number | null; addedAt: number; open: boolean;
      plan: string | null; validUntil: string | null; state: "valid" | "grace" | "read_only" | null; checked: string | null; canSync: boolean;
    }> } | null>,
  /** Activation screen only: sign in or enter a key; the main process talks to the website. */
  pcCode: () => ipcRenderer.invoke("desktop:pc-code") as Promise<string | null>,
  /** The app's own screens only (activation, print agent): put text on the clipboard. */
  copy: (text: string) => ipcRenderer.invoke("desktop:copy", text) as Promise<boolean>,
  activate: (input: { method: "login"; email: string; password: string } | { method: "key"; key: string } | { method: "code"; code: string }) =>
    ipcRenderer.invoke("desktop:activate", input) as Promise<{ ok: boolean; error?: string; business?: string; nodeCode?: string }>,
  /** Settings › Shop PC, on the shop PC itself (docs/18 §7h): run the PC checks again, add the firewall rule, sync now. */
  hub: {
    check: () => ipcRenderer.invoke("desktop:hub-check") as Promise<boolean>,
    fixFirewall: () => ipcRenderer.invoke("desktop:hub-firewall") as Promise<{ ok: boolean; error?: string }>,
    syncNow: () => ipcRenderer.invoke("desktop:hub-sync") as Promise<boolean>,
  },
  /** The update window only (static/update.html): the download / install state as it changes, and its buttons. */
  onUpdateState: (fn: (s: unknown) => void) => {
    ipcRenderer.on("desktop:update-state", (_e, s) => fn(s));
    void ipcRenderer.invoke("desktop:update", "get").then((s) => { if (s) fn(s); });
  },
  updateAction: (what: "restart" | "later" | "hide") => ipcRenderer.invoke("desktop:update", what) as Promise<unknown>,
  /** Settings › Backups on this PC (docs/38): back up now, restore (the file dialog), this PC's backup folder, and a
   *  folder to copy backups to. */
  backup: {
    now: () => ipcRenderer.invoke("desktop:backup-now") as Promise<{ ok: boolean; file?: string; error?: string }>,
    restore: () => ipcRenderer.invoke("desktop:backup-restore") as Promise<boolean>,
    /** a copy the app server fetched from a place (docs/38 §14) */
    restoreFile: (file: string) => ipcRenderer.invoke("desktop:backup-restore-file", file) as Promise<boolean>,
    folder: (op: "get" | "open" | "change" | "pick") => ipcRenderer.invoke("desktop:backup-folder", op) as Promise<string | null>,
  },
  /** The "This backup is locked" window only (static/unlock.html). */
  unlock: (op: { op: "info" } | { op: "open"; passphrase: string } | { op: "cancel" }) => ipcRenderer.invoke("desktop:unlock", op) as Promise<{ ok: boolean; name?: string; error?: string }>,
  /** Settings › Sync on this PC (docs/18 §7i): run a sync now. */
  sync: {
    now: () => ipcRenderer.invoke("desktop:sync-now") as Promise<boolean>,
  },
  /** A counter the shop PC turned off: back to the welcome screen. */
  changeSetup: () => ipcRenderer.invoke("desktop:change-setup") as Promise<boolean>,
  /** Print-agent screen only: the key that lets this PC print the website's kitchen tickets. */
  printAgent: (op: { op: "get" } | { op: "set"; key: string } | { op: "clear" }) => ipcRenderer.invoke("desktop:print-agent", op) as Promise<{ ok: boolean; error?: string; hasKey?: boolean; site?: string;
    status?: { state: string; message: string; printed: number; failed: number; lastAt: number | null } }>,
});
