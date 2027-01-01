import { app } from "electron";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { dataDir, printers, savePrinters } from "./companies";

/**
 * Per-company settings (config.json in the open company's folder, docs/39) — the printers belong to the PC and are kept
 * with the list of companies (companies.ts).
 * - mode: "local" = this PC runs the app and its own database (setup A, docs/18 §0) — the shop PC (host) when it
 *   shares on Wi-Fi; "client" = a counter of another shop PC on the Wi-Fi (shopPc), nothing kept here; "remote" = the
 *   website (B1); null = not chosen yet (the welcome screen asks, and looks for a shop PC already running).
 * - shareOnLan: other PCs / tablets on the shop Wi-Fi may open this PC (hub) at http://<ip>:<lanPort>.
 * - offlineHosts: the company's shop PC(s) a "remote" counter switches to while the website can't be reached (docs/18
 *   §7d) — handed over by the website (Settings › Business), kept here so it is known offline.
 * The website address is app.json's appUrl (`DESKTOP_APP_URL` overrides it while developing).
 */
export type OfflineHost = { name: string; address: string; port: number };
export type OfflineHosts = { business: string; name: string; enabled: boolean; hosts: OfflineHost[]; savedAt: number };
/** The shop PC a "client" counter works on, with its business's global id — found again by it if its address changes. */
export type ShopPc = OfflineHost & { business: string | null };

export type DesktopConfig = {
  mode: "local" | "remote" | "client" | null;
  shopPc: ShopPc | null;
  /** A second shop PC of this business seen on the Wi-Fi, already asked about ("address:port") — asked once. */
  secondHostSeen: string | null;
  appUrl: string;
  shareOnLan: boolean;
  lanPort: number;
  backupDir: string | null;
  lastBackupAt: number | null;
  /** Backups made while this company was closed (after a switch, docs/39 §5): told to its app server — which copies them
   *  to the Backups places off this PC (docs/38) — when the company is next opened. */
  pendingReports: Array<{ path: string; kind: "daily" | "manual" | "quit" }>;
  /** Receipts (80 mm) go here silently; null = ask every time. */
  receiptPrinter: string | null;
  /** A4 invoices, statements and reports; null = ask every time. */
  documentPrinter: string | null;
  offlineHosts: OfflineHosts | null;
  /** Ed25519 public key that verifies licences (docs/19 §5) — built in (app.json), not saved per install. */
  licencePublicKey: string;
};

const file = (dir = dataDir()) => path.join(dir, "config.json");

const shipped = (): { appUrl?: string; licencePublicKey?: string; googleDrive?: { clientId?: string; clientSecret?: string } } => {
  try { return JSON.parse(readFileSync(path.join(app.getAppPath(), "app.json"), "utf8")); } catch { return {}; }
};
function shippedUrl(): string {
  return process.env.DESKTOP_APP_URL || shipped().appUrl || "https://erp.quikpair.com";
}

/**
 * The Google OAuth client (installed app) for backups to Google Drive (docs/38 §5c): app.json `googleDrive`, or
 * DESKTOP_GDRIVE_CLIENT_ID / _SECRET while developing. The one set in Super admin (gdrive-client.json, licence.ts) wins
 * over this; with neither, Google Drive is greyed out.
 */
export function gdriveClient(): { id: string; secret: string } | null {
  const g = shipped().googleDrive;
  const id = process.env.DESKTOP_GDRIVE_CLIENT_ID || g?.clientId || "";
  return id ? { id, secret: process.env.DESKTOP_GDRIVE_CLIENT_SECRET || g?.clientSecret || "" } : null;
}

export function loadConfig(): DesktopConfig {
  const c = readConfig();
  const p = printers();
  return { ...c, receiptPrinter: p.receiptPrinter !== undefined ? p.receiptPrinter ?? null : c.receiptPrinter, documentPrinter: p.documentPrinter !== undefined ? p.documentPrinter ?? null : c.documentPrinter };
}

function readConfig(): DesktopConfig {
  const base: DesktopConfig = { mode: null, appUrl: shippedUrl(), shareOnLan: false, lanPort: 3017, backupDir: null, lastBackupAt: null, pendingReports: [], receiptPrinter: null, documentPrinter: null, offlineHosts: null, shopPc: null, secondHostSeen: null,
    licencePublicKey: process.env.DESKTOP_LICENCE_PUBLIC_KEY || shipped().licencePublicKey || "" };
  try {
    if (existsSync(file())) {
      const saved = JSON.parse(readFileSync(file(), "utf8")) as Partial<DesktopConfig>;
      // the website is the shipped one unless DESKTOP_APP_URL says otherwise: a stale saved URL must not pin an install
      const { appUrl: _ignored, licencePublicKey: _builtIn, ...rest } = saved;
      return { ...base, ...rest, mode: process.env.DESKTOP_MODE === "local" || process.env.DESKTOP_MODE === "remote" ? process.env.DESKTOP_MODE : rest.mode ?? null };
    }
  } catch { /* unreadable config: start from defaults */ }
  return { ...base, mode: process.env.DESKTOP_MODE === "local" || process.env.DESKTOP_MODE === "remote" ? process.env.DESKTOP_MODE : null };
}

export function saveConfig(c: DesktopConfig) {
  savePrinters({ receiptPrinter: c.receiptPrinter, documentPrinter: c.documentPrinter });
  mkdirSync(path.dirname(file()), { recursive: true });
  const { appUrl: _notSaved, licencePublicKey: _builtIn, ...rest } = c;
  writeFileSync(file(), JSON.stringify(rest, null, 2));
}

/**
 * Another company's saved settings (docs/39 §5: the company just closed, backed up in the background): read, and change
 * only the given fields — its other settings stay as it saved them.
 */
export function readConfigIn(dir: string): Partial<DesktopConfig> {
  try { return existsSync(file(dir)) ? JSON.parse(readFileSync(file(dir), "utf8")) as Partial<DesktopConfig> : {}; } catch { return {}; }
}
export function patchConfigIn(dir: string, patch: (c: Partial<DesktopConfig>) => Partial<DesktopConfig>) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(file(dir), JSON.stringify({ ...readConfigIn(dir), ...patch(readConfigIn(dir)) }, null, 2));
}
