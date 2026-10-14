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
});
