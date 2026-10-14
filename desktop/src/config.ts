import { app } from "electron";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

/**
 * Per-install settings in the user's app-data folder (config.json): which server this copy opens and the printers it
 * prints to without asking. The shipped default server is app.json; `DESKTOP_APP_URL` overrides it while developing.
 */
export type DesktopConfig = {
  appUrl: string;
  /** Receipts (80 mm, /print/sales/… in receipt format) go here silently; null = ask every time. */
  receiptPrinter: string | null;
  /** A4 invoices, statements and reports; null = ask every time. */
  documentPrinter: string | null;
};

const file = () => path.join(app.getPath("userData"), "config.json");

function shippedUrl(): string {
  if (process.env.DESKTOP_APP_URL) return process.env.DESKTOP_APP_URL;
  try { return (JSON.parse(readFileSync(path.join(app.getAppPath(), "app.json"), "utf8")) as { appUrl: string }).appUrl; }
  catch { return "https://erp.quikpair.com"; }
}

export function loadConfig(): DesktopConfig {
  const base: DesktopConfig = { appUrl: shippedUrl(), receiptPrinter: null, documentPrinter: null };
  try {
    if (existsSync(file())) {
      const saved = JSON.parse(readFileSync(file(), "utf8")) as Partial<DesktopConfig>;
      // the server is the shipped one unless DESKTOP_APP_URL says otherwise: a stale saved URL must not pin an install
      return { ...base, receiptPrinter: saved.receiptPrinter ?? null, documentPrinter: saved.documentPrinter ?? null };
    }
  } catch { /* unreadable config: start from defaults */ }
  return base;
}

export function saveConfig(c: DesktopConfig) {
  mkdirSync(path.dirname(file()), { recursive: true });
  writeFileSync(file(), JSON.stringify({ receiptPrinter: c.receiptPrinter, documentPrinter: c.documentPrinter }, null, 2));
}
