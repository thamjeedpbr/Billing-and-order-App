import { contextBridge, ipcRenderer } from "electron";

/**
 * The only thing the web app sees of the desktop shell: `window.desktop` (src/lib/desktop.ts on the web side). No Node,
 * no file system — printing goes through the main process, which picks the printer from the install's settings.
 */
contextBridge.exposeInMainWorld("desktop", {
  isDesktop: true,
  platform: process.platform,
  /** Print the current page: silently to the chosen receipt / document printer, or with the dialog when none is set. */
  print: (kind: "receipt" | "document") => ipcRenderer.invoke("desktop:print", kind) as Promise<{ ok: boolean; error?: string }>,
  /** Welcome screen only (the main process refuses anyone else): run on this PC, or open the website. */
  chooseMode: (mode: "local" | "remote") => ipcRenderer.invoke("desktop:choose-mode", mode) as Promise<boolean>,
  /** Activation screen only: sign in or enter a key; the main process talks to the website. */
  pcCode: () => ipcRenderer.invoke("desktop:pc-code") as Promise<string | null>,
  activate: (input: { method: "login"; email: string; password: string } | { method: "key"; key: string } | { method: "code"; code: string }) =>
    ipcRenderer.invoke("desktop:activate", input) as Promise<{ ok: boolean; error?: string; business?: string; nodeCode?: string }>,
  /** Print-agent screen only: the key that lets this PC print the website's kitchen tickets. */
  printAgent: (op: { op: "get" } | { op: "set"; key: string } | { op: "clear" }) => ipcRenderer.invoke("desktop:print-agent", op) as Promise<{ ok: boolean; error?: string; hasKey?: boolean; site?: string;
    status?: { state: string; message: string; printed: number; failed: number; lastAt: number | null } }>,
});
