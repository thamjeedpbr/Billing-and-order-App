import { app, BrowserWindow, Menu, Notification, clipboard, dialog, ipcMain, session, shell, systemPreferences, type MenuItemConstructorOptions, type WebContents } from "electron";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { autoUpdater } from "electron-updater";
import { gdriveClient, loadConfig, patchConfigIn, readConfigIn, saveConfig, type DesktopConfig, type ShopPc } from "./config";
import { loadSecrets, type Secrets } from "./secrets";
import { companyDatabaseUrl, killPostgres, pgBin, startPostgres, stopPostgres } from "./postgres";
import { bootDatabase, bootDirectDatabase, createCompanyDatabase, freePort, serverDir, startServer, stopServer, killServer, onServerCrash } from "./server";
import { addCompany, companies, current, dbName, dbOf, describe, dropIfNotSetUp, folderOf, noteStanding, registry, rename as renameCompany, setAskAtStart, setCurrent, twin } from "./companies";
import { backupNow, clearRestoreDir, defaultBackupDir, isLocked, restoreDir, restoreFrom, unlockBackup } from "./backup";
import { showStrip } from "./backup-strip";
import type { Company } from "./companies-core";
import { listen, type Live } from "./realtime";
import { agentStatus, clearAgentKey, collectOnce, KEY_FORMAT, readAgentKey, runLocalPrinting, saveAgentKey, startAgent } from "./print-agent";
import { checkHost, cleanHosts, findHosts, hostOrigin, startFallback, type Fallback } from "./fallback";
import { listBluetooth, writeBluetooth } from "./bluetooth";
import { cleanChoice, isKind, missingPrinter, printerState, printError, testPageHtml, type PrinterKind } from "./printers-core";
import { answerDiscovery, HUB_PORTS, lanAddresses, portFree } from "./lan-scan";
import { checkNow, closeUpdateWindow, startUpdates, updateState } from "./updates";
import { aiPanel, hideAll as hideAiPanel, setWebsite as setAiWebsite, watchWindow as watchAiPanel, type AiOp } from "./ai-panel";
import { sendDeviceId } from "./hub-device";
import { fixFirewall, probeHub } from "./hub-probe";
import { activate as activateLicence, activateWithCode, check as checkWithQuikpair, currentLicence, licenceFile, machineHash, pcCode, readDirect, readToken, renew as renewLicence, reportCounter, saveDirect, type CheckResult } from "./licence";
import { becomeCounter } from "./counter-core";
import { ago, changesBetween, fmtDay, standingOf } from "./company-check-core";

/**
 * Desktop app (docs/18-desktop-offline.md).
 * - mode "local" (B2, setup A): this PC runs Postgres + the app server; works with no internet; with "Share on shop
 *   Wi-Fi" other PCs / tablets open http://<this PC>:3017.
 * - mode "remote" (B1): the website in a window, with silent printing and the scale; with a shop PC set for the
 *   company, it switches to that PC while the website can't be reached and back when it can (fallback.ts, docs/18 §7d).
 * - mode "client": a counter of another shop PC on the Wi-Fi (one shop PC per Wi-Fi, the rest counters) — its pages in
 *   this window; found again by its business if the router gives it a new address.
 * First launch asks which (static/welcome.html), after looking for a shop PC already on the Wi-Fi. Pages get no Node —
 * only window.desktop from preload.ts.
 *
 * More than one company on this PC (docs/39): each has its own database, licence, secrets and settings (companies.ts);
 * one is open at a time; the Company menu (and static/companies.html) switches, adds and lists them.
 */

let config: DesktopConfig;
let secrets: Secrets | null = null;
let main: BrowserWindow | null = null;
let origin = "";          // the app's origin: the website, or this PC's own server
let pgPort = 0, appPort = 0, databaseUrl = "";
let pgServer = "";        // this PC's PostgreSQL (its "postgres" database) while it runs — every company's database is on it
let directHost: string | null = null; // setup D: the business database this PC works on (host only, for the menu)
let quitting = false;
let localUrl = "";        // this PC's own app server on setups A–C (backups report to it, docs/38); "" on setup D / remote
let backupOnQuit = false; // Settings › Backups: also back up when the app is closed
let backingUp: Promise<string> | null = null;
let stopDiscovery = () => {};
let fallback: Fallback | null = null;  // remote mode: website ⇄ shop PC
const timers: NodeJS.Timeout[] = [];

const STATIC = (f: string) => path.join(__dirname, "..", "static", f);

/**
 * Make a backup in this PC's backup folder, then tell the app server, which copies it to the places off this PC
 * (Settings › Backups, docs/38). One at a time: a second ask while one runs gets the same file. A backup of the company
 * closed just before (docs/39 §5) finishes first — never two at once.
 */
function makeBackup(kind: "daily" | "manual" | "quit"): Promise<string> {
  backingUp ??= (async () => {
    await closedBackup?.done;
    const name = current().name;
    setBackupStatus({ name, pct: 0, state: "running" });
    try {
      const file = await backupNow(config.backupDir ?? defaultBackupDir(), databaseUrl, undefined, (pct) => setBackupStatus({ name, pct, state: "running" }));
      config.lastBackupAt = Date.now(); saveConfig(config); void buildMenu();
      setBackupStatus({ name, pct: 100, state: "done" });
      await reportBackup(file, kind);
      return file;
    } catch (err) {
      setBackupStatus({ name, pct: 0, state: "failed", error: errText(err) });
      throw err;
    }
  })().finally(() => { backingUp = null; });
  return backingUp;
}
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err)).split("\n")[0]!.slice(0, 200);

/**
 * A backup running while the window works on (the daily one, Back up now, the company just closed): the strip over the
 * window's corner (backup-strip.ts), the window title, the taskbar / Dock progress and the Company menu say how far it
 * has got. "Done" goes after a few seconds; "failed" stays until closed (×, or the Company menu).
 */
type BackupStatus = { name: string; pct: number; state: "running" | "done" | "failed"; error?: string };
let backupStatus: BackupStatus | null = null;
let statusTimer: NodeJS.Timeout | null = null;
let statusMenuKey = "";
let onBackupScreen = false;              // the "Backing up…" screen shows the percentage itself: no strip over it
let screenWatcher: ((pct: number) => void) | null = null;
const statusText = (s: BackupStatus) => s.state === "running" ? `Backing up ${s.name}… ${s.pct}%` : s.state === "done" ? `Backup of ${s.name} done` : `Backup of ${s.name} failed — ${s.error ?? "see the logs"}`;
function setBackupStatus(s: BackupStatus | null) {
  if (s) s = { ...s, pct: Math.max(0, Math.min(100, Math.round(s.pct))) };
  backupStatus = s;
  if (statusTimer) { clearTimeout(statusTimer); statusTimer = null; }
  if (s?.state === "done") statusTimer = setTimeout(() => { if (backupStatus === s) setBackupStatus(null); }, 6_000);
  if (s?.state === "running") screenWatcher?.(s.pct);
  showStrip(main, s && !onBackupScreen ? { text: statusText(s), pct: s.pct, tone: s.state } : null, () => setBackupStatus(null));
  if (main && !main.isDestroyed()) main.setProgressBar(s?.state === "running" ? Math.max(0.01, s.pct / 100) : -1);
  setTitle();
  // the menu is rebuilt on a change of state and every 10 %, not on every step
  const key = s ? `${s.name}|${s.state}|${s.state === "running" ? Math.floor(s.pct / 10) : ""}` : "";
  if (key !== statusMenuKey) { statusMenuKey = key; void buildMenu(); }
}

/** The "Backing up…" screen (static/starting.html): show `step`, then the backup's percentage as it goes. */
function backupWithProgress(step: string, kind: "manual" | "quit"): Promise<string> {
  return onScreen(step, async () => { const f = await makeBackup(kind); screenWatcher?.(100); return f; });
}

/** Show the "Backing up…" screen while `work` runs, following the backup's percentage. */
async function onScreen<T>(step: string, work: () => Promise<T>): Promise<T> {
  if (main) await load(main.loadFile(STATIC("starting.html"), { query: { step, detail: "Keep the app open — a big company can take a few minutes.", progress: String(backupStatus?.state === "running" ? backupStatus.pct : 0) } }));
  const show = (pct: number) => void main?.webContents.executeJavaScript(`window.progress?.(${pct})`).catch(() => {});
  onBackupScreen = true; screenWatcher = show; setBackupStatus(backupStatus);
  try { return await work(); } finally { onBackupScreen = false; screenWatcher = null; setBackupStatus(backupStatus); }
}

/**
 * docs/39 §5: the company just closed is backed up after the next one has opened, on the same PostgreSQL (every
 * company's database is on this PC's one server; the closed one has nothing writing to it). Into its own backup folder,
 * and its own config.json gets the time. Its app server isn't running, so the copy to its Backups places off this PC
 * (docs/38) can't be made now: the file is remembered (`pendingReports`) and told to its app server when it is next
 * opened. A failure is logged and shown, and blocks nothing.
 */
let closedBackup: { id: string; name: string; done: Promise<void> } | null = null;
function backupClosedCompany(c: Company, opened: string) {
  if (!pgServer) {
    setBackupStatus({ name: c.name, pct: 0, state: "failed", error: `not done: ${opened} didn't open a database on this PC — use This PC › Back up now when ${c.name} is open` });
    return;
  }
  const folder = folderOf(c);
  const dir = readConfigIn(folder).backupDir ?? path.join(folder, "backups");
  const url = companyDatabaseUrl(pgServer, dbOf(c));
  const done = (async () => {
    await backingUp?.catch(() => {}); // the open company's own backup first, if one is running
    setBackupStatus({ name: c.name, pct: 0, state: "running" });
    try {
      const file = await backupNow(dir, url, undefined, (pct) => setBackupStatus({ name: c.name, pct, state: "running" }));
      patchConfigIn(folder, (saved) => ({ lastBackupAt: Date.now(), pendingReports: [...(saved.pendingReports ?? []), { path: file, kind: "quit" as const }].slice(-14) }));
      setBackupStatus({ name: c.name, pct: 100, state: "done" });
    } catch (err) {
      console.error(`backup of ${c.name} (closed) failed`, err);
      setBackupStatus({ name: c.name, pct: 0, state: "failed", error: errText(err) });
    }
  })().finally(() => { closedBackup = null; void buildMenu(); });
  closedBackup = { id: c.id, name: c.name, done };
}

/**
 * Before PostgreSQL stops (a switch, a restart, closing the app): a backup still running finishes first — stopping the
 * database would break it. With `step`, the "Backing up…" screen shows how far it has got.
 */
async function waitForBackups(step?: (name: string) => string) {
  for (;;) {
    const run = closedBackup ? { name: closedBackup.name, done: closedBackup.done } : backingUp ? { name: current().name, done: backingUp.then(() => {}, () => {}) } : null;
    if (!run) return;
    if (step && main) await onScreen(step(run.name), () => run.done);
    else await run.done;
  }
}
/** Tell the app server about a backup file (it records it; a restore's safety copy stays on the PC). Never throws. */
async function reportBackup(file: string, kind: "daily" | "manual" | "quit" | "restore") {
  if (!localUrl || !secrets) return;
  await fetch(`${localUrl}/api/hub/backup`, { method: "POST", headers: { Authorization: `Bearer ${secrets.jobSecret}`, "Content-Type": "application/json" }, body: JSON.stringify({ path: file, kind }) })
    .catch((err) => console.error("backup report failed", err));
}
const isOfflinePage = (url: string) => url.split("?")[0] === pathToFileURL(STATIC("offline.html")).href;
const pcLabel = (h: { name: string; address: string; port: number }) => (h.name ? `${h.name} (${h.address})` : h.address) + (h.port !== 3017 ? `:${h.port}` : "");
const isStaticPage = (url: string) => ["offline.html", "welcome.html", "starting.html", "activate.html", "print-agent.html", "update.html", "companies.html", "unlock.html"].some((f) => url.split("?")[0] === pathToFileURL(STATIC(f)).href);
// development only: run the local app without activating (never in an installed build)
const noLicence = () => !app.isPackaged && process.env.DESKTOP_NO_LICENCE === "1";
const isAppUrl = (url: string) => {
  try {
    const u = new URL(url);
    if (!origin) return false;
    if (u.origin === origin) return true;
    // remote mode on the shop PC while the internet is down (docs/18 §7d)
    if (config.mode === "remote" && fallback?.origin() === u.origin) return true;
    // the local server is the same app whether it is reached as 127.0.0.1 or localhost
    const o = new URL(origin);
    return config.mode === "local" && o.port === u.port && u.protocol === "http:" && ["127.0.0.1", "localhost"].includes(u.hostname);
  } catch { return false; }
};
const webPreferences = () => ({ preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false });

function lockDown(wc: WebContents) {
  // links to anywhere else open in the user's browser; the window itself never leaves the app
  wc.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url)) return { action: "allow", overrideBrowserWindowOptions: { width: 900, height: 1000, autoHideMenuBar: true, webPreferences: webPreferences() } };
    if (/^https?:|^mailto:|^tel:|^whatsapp:/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  wc.on("will-navigate", (e, url) => {
    if (isAppUrl(url) || isStaticPage(url)) return;
    e.preventDefault();
    if (/^https?:/.test(url)) void shell.openExternal(url);
  });
  // the website can't be reached: the offline screen, which returns by itself (remote mode)
  wc.on("did-fail-load", (_e, code, _desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || !isAppUrl(url)) return;
    // a counter of a shop PC that is off or moved: the offline screen while it is asked again / looked for
    if (config.mode === "client" && config.shopPc && wc === main?.webContents) {
      void wc.loadFile(STATIC("offline.html"), { query: { url, host: pcLabel(config.shopPc), mode: "host" } });
      retryShopPc(url);
      return;
    }
    if (config.mode !== "remote") return;
    // a shop PC page that failed: the offline screen goes back to the website's same page, never to that PC again
    const pc = fallback?.origin();
    const back = pc && url.startsWith(pc) ? new URL(url.slice(pc.length) || "/", config.appUrl).href : url;
    void wc.loadFile(STATIC("offline.html"), { query: { url: back } });
    if (wc === main?.webContents) fallback?.loadFailed();
  });
}

function createWindow() {
  main = new BrowserWindow({ width: 1366, height: 860, minWidth: 1024, minHeight: 640, show: false, title: "Quikpair ERP",
    webPreferences: { ...webPreferences(), backgroundThrottling: false } }); // a minimised window still hears new orders and rings
  main.once("ready-to-show", () => main?.show());
  main.maximize();
  main.on("closed", () => { main = null; });
  // the window says which company is open (docs/39); a page's own <title> doesn't replace it
  main.on("page-title-updated", (e) => { e.preventDefault(); setTitle(); });
  setTitle();
  // the shop PC fallback: a counter in use never jumps back to the website mid-bill; a note on the shop PC's pages
  main.webContents.on("before-input-event", () => fallback?.input());
  main.webContents.on("did-finish-load", () => fallback?.pageLoaded());
  setAiWebsite(config.appUrl);
  watchAiPanel(main);
}

function setTitle() {
  if (!main || main.isDestroyed()) return;
  const t = companies().length > 1 || current().bid ? `Quikpair ERP — ${current().name}` : "Quikpair ERP";
  // a backup in the background says how far it has got there too (the strip, the Company menu)
  main.setTitle(backupStatus?.state === "running" ? `${t} — ${statusText(backupStatus)}` : t);
}

/**
 * On the app's own pages only: Web Serial (the scale, useScale.ts; a label printer on a COM port) and WebUSB (a label
 * printer on "USB on this computer", lib/print/local-device.ts), and the camera for the Scan button (CameraScan.tsx) —
 * video only, never the microphone. Nothing else is granted, and nothing at all to other pages. Windows still needs
 * Settings › Privacy › Camera › "Let desktop apps access your camera"; macOS asks once (NSCameraUsageDescription), here
 * on the first Scan.
 */
function permissions() {
  const s = session.defaultSession;
  const allowed = new Set(["serial", "usb", "clipboard-sanitized-write", "fullscreen"]);
  s.setPermissionCheckHandler((_wc, permission, o, details) => {
    if (permission === "media") return details.mediaType === "video" && isAppUrl(o);
    return allowed.has(permission) && isAppUrl(o);
  });
  s.setPermissionRequestHandler((wc, permission, cb, details) => {
    const url = wc.getURL();
    if (permission === "media") {
      const types = "mediaTypes" in details ? details.mediaTypes ?? [] : [];
      if (!(types.length > 0 && types.every((t) => t === "video") && isAppUrl(url))) return cb(false);
      if (process.platform !== "darwin") return cb(true);
      // macOS: ask for the camera now, so the system prompt shows and a refusal is the user's, not a silent no.
      void systemPreferences.askForMediaAccess("camera").then(cb, () => cb(false));
      return;
    }
    cb(allowed.has(permission) && isAppUrl(url));
  });
  s.setDevicePermissionHandler((d) => (d.deviceType === "serial" || d.deviceType === "usb") && isAppUrl(d.origin));
  /** One device → that one; several → ask; none or Cancel → "" (the page sees the picker cancelled). */
  const pick = (labels: string[], ids: string[], cb: (id: string) => void) => {
    if (ids.length <= 1) return cb(ids[0] ?? "");
    void dialog.showMessageBox({ type: "question", message: "Which port is the device on?", buttons: [...labels, "Cancel"], cancelId: labels.length })
      .then(({ response }) => cb(ids[response] ?? ""));
  };
  s.on("select-serial-port", (e, ports, wc, cb) => {
    e.preventDefault();
    if (!isAppUrl(wc.getURL())) return cb("");
    pick(ports.map((p) => p.displayName || p.portName || p.portId), ports.map((p) => p.portId), cb);
  });
  s.on("select-usb-device", (e, details, cb) => {
    e.preventDefault();
    if (!isAppUrl(details.frame?.url ?? "")) return cb();
    const devices = details.deviceList;
    pick(devices.map((d) => [d.manufacturerName, d.productName].filter(Boolean).join(" ") || `USB ${d.vendorId.toString(16)}:${d.productId.toString(16)}`),
      devices.map((d) => d.deviceId), (id) => (id ? cb(id) : cb()));
  });
}

let stopAgent: (() => void) | null = null;
/** (Re)start the website print agent from the saved key; nothing runs without one. */
function restartAgent() {
  stopAgent?.(); stopAgent = null;
  const key = readAgentKey();
  if (key) stopAgent = startAgent(config.appUrl, key);
  else Object.assign(agentStatus, { state: "off", message: "Not set up" });
}
let agentWin: BrowserWindow | null = null;
function openPrintAgent() {
  if (agentWin) { agentWin.focus(); return; }
  agentWin = new BrowserWindow({ width: 560, height: 600, parent: main ?? undefined, title: "Print website orders", autoHideMenuBar: true, webPreferences: webPreferences() });
  agentWin.on("closed", () => { agentWin = null; });
  void agentWin.loadFile(STATIC("print-agent.html"));
}

/** Print a window's page: silently to `chosen`, or with the system dialog when it is null. */
function printContents(wc: WebContents, kind: PrinterKind, chosen: string | null): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    wc.print({ silent: !!chosen, deviceName: chosen ?? undefined, printBackground: true, margins: kind === "receipt" ? { marginType: "none" } : undefined },
      (ok, error) => resolve(ok ? { ok } : { ok, error: printError(chosen, error) }));
  });
}
/** The test page, from a hidden window of its own. */
async function testPrint(kind: PrinterKind, chosen: string | null): Promise<{ ok: boolean; error?: string }> {
  const w = new BrowserWindow({ show: false, width: 420, height: 400, webPreferences: { sandbox: true, javascript: false } });
  try {
    await w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(testPageHtml(kind, chosen ?? "Printer picked in the dialog"))}`);
    return await printContents(w.webContents, kind, chosen);
  } catch (err) { return { ok: false, error: errText(err) }; } finally { w.destroy(); }
}

/** kept while shown: a collected notification loses its click */
let orderNote: Notification | null = null;
function ipc() {
  // window.desktop.aiPanel (docs/26 › AI button): the chat website beside the app's own page, main window only
  ipcMain.handle("desktop:ai-panel", async (e, op: AiOp) => {
    if (!main || e.sender !== main.webContents || !isAppUrl(e.sender.getURL()) || !op || typeof op !== "object") return false;
    if (op.op === "show" && op.bounds && !["x", "y", "width", "height"].every((k) => Number.isFinite((op.bounds as Record<string, unknown>)[k]))) return false;
    try { return await aiPanel(main, op); } catch { hideAiPanel(); return false; }
  });
  // window.desktop.print(kind): silently to the chosen printer, or the system dialog when none is set for that kind
  // (`ask`: the dialog this once, after the chosen printer failed)
  ipcMain.handle("desktop:print", async (e, kind: PrinterKind, o?: { ask?: boolean }) => {
    if (!isAppUrl(e.sender.getURL())) return { ok: false, error: "Not allowed" };
    const chosen = o?.ask ? null : kind === "receipt" ? config.receiptPrinter : config.documentPrinter;
    const missing = chosen ? missingPrinter(chosen, await e.sender.getPrintersAsync().catch(() => [])) : null;
    return missing ? { ok: false, error: missing } : printContents(e.sender, kind, chosen);
  });
  // window.desktop.orderAlert: a new order while this window is not in front (OrderAlerts.tsx). The page makes the sound.
  ipcMain.handle("desktop:order-alert", (e, v: { title?: unknown; body?: unknown }) => {
    const w = main;
    if (!w || w.isDestroyed() || e.sender !== w.webContents || !isAppUrl(e.sender.getURL()) || typeof v?.title !== "string") return false;
    if (w.isFocused()) return false;
    w.flashFrame(true);
    w.once("focus", () => w.flashFrame(false));
    if (!Notification.isSupported()) return false;
    orderNote?.close();
    orderNote = new Notification({ title: v.title.slice(0, 80), body: typeof v.body === "string" ? v.body.slice(0, 200) : "", silent: true });
    orderNote.on("click", () => { if (w.isDestroyed()) return; if (w.isMinimized()) w.restore(); w.show(); w.focus(); });
    orderNote.show();
    return true;
  });
  // window.desktop.printers ("Printer for this counter"): the same choice as the Printers menu, for every company on this PC
  ipcMain.handle("desktop:printers", async (e, op: { op: "list" } | { op: "set"; kind: unknown; name: unknown } | { op: "test"; kind: unknown }) => {
    if (!isAppUrl(e.sender.getURL()) || !op || typeof op !== "object") return null;
    const installed = await e.sender.getPrintersAsync().catch(() => []);
    if (op.op === "test") {
      if (!isKind(op.kind)) return { ok: false, error: "Not allowed" };
      const chosen = op.kind === "receipt" ? config.receiptPrinter : config.documentPrinter;
      const missing = missingPrinter(chosen, installed);
      return missing ? { ok: false, error: missing } : testPrint(op.kind, chosen);
    }
    if (op.op === "set") {
      const name = cleanChoice(op.name, installed);
      if (!isKind(op.kind) || name === undefined) return null;
      config[op.kind === "receipt" ? "receiptPrinter" : "documentPrinter"] = name;
      saveConfig(config); void buildMenu();
    }
    return printerState({ receipt: config.receiptPrinter, document: config.documentPrinter }, installed);
  });
  // the website (Settings › Business, every page) hands over the company's shop PC list — only the website itself may
  ipcMain.handle("desktop:remember-hosts", async (e, v: unknown) => {
    if (config.mode !== "remote" || new URL(e.sender.getURL()).origin !== new URL(config.appUrl).origin) return false;
    const h = cleanHosts(v);
    if (!h) return false;
    const before = JSON.stringify(config.offlineHosts && { ...config.offlineHosts, savedAt: 0 });
    if (before === JSON.stringify({ ...h, savedAt: 0 })) return true;
    config.offlineHosts = h; saveConfig(config); void buildMenu();
    return true;
  });
  // Bluetooth printers (bluetooth.ts, kitchen-orders.md §3): the paired printers' ports, and one ticket to one of them
  ipcMain.handle("desktop:bt-list", async (e) => (isAppUrl(e.sender.getURL()) ? listBluetooth() : { ok: false, error: "Not allowed" }));
  ipcMain.handle("desktop:bt-write", async (e, v: { device?: unknown; data?: unknown }) => {
    if (!isAppUrl(e.sender.getURL())) return { ok: false, error: "Not allowed" };
    if (typeof v?.device !== "string" || typeof v?.data !== "string" || v.data.length > 4_000_000) return { ok: false, error: "Nothing to print" };
    return writeBluetooth(v.device, v.data);
  });
  // Settings › Business › Check: can this PC reach that shop PC now?
  ipcMain.handle("desktop:check-host", async (e, v: { address?: unknown; port?: unknown; business?: unknown }) => {
    if (!isAppUrl(e.sender.getURL())) return { ok: false, error: "Not allowed" };
    return checkHost({ address: String(v?.address ?? "").trim().toLowerCase(), port: Number(v?.port) }, typeof v?.business === "string" ? v.business : null);
  });
  // Settings › Business › Find: this business's shop PCs on this PC's Wi-Fi
  ipcMain.handle("desktop:find-hosts", async (e, v: { business?: unknown; ports?: unknown }) => {
    if (!isAppUrl(e.sender.getURL())) return [];
    const ports = Array.isArray(v?.ports) ? v.ports.map(Number).filter((p) => Number.isInteger(p) && p > 0 && p < 65536).slice(0, 5) : [];
    return findHosts(typeof v?.business === "string" ? v.business : null, ports);
  });
  // Settings › Shop PC (docs/18 §7h) — this PC's own pages only, while it is the shop PC
  const onHubPage = (url: string) => config.mode === "local" && config.shareOnLan && !!hubUrl && isAppUrl(url);
  ipcMain.handle("desktop:hub-check", async (e) => {
    if (!onHubPage(e.sender.getURL())) return false;
    await probeNow();
    return true;
  });
  ipcMain.handle("desktop:hub-firewall", async (e) => {
    if (!onHubPage(e.sender.getURL())) return { ok: false, error: "Not allowed" };
    const r = await fixFirewall();
    await probeNow();
    return r;
  });
  ipcMain.handle("desktop:hub-sync", async (e) => {
    if (!onHubPage(e.sender.getURL()) || !syncNow) return false;
    syncNow();
    return true;
  });
  // Settings › Sync (docs/18 §7i), on this PC's own app: run a sync now (this shell holds the sync token)
  ipcMain.handle("desktop:sync-now", async (e) => {
    if (config.mode !== "local" || !syncNow || !isAppUrl(e.sender.getURL())) return false;
    syncNow();
    return true;
  });
  // Settings › Backups on this PC (docs/38): back up now, restore, the PC's backup folder, a folder to copy to
  const onBackupPage = (url: string) => config.mode === "local" && !!localUrl && isAppUrl(url);
  ipcMain.handle("desktop:backup-now", async (e) => {
    if (!onBackupPage(e.sender.getURL())) return { ok: false, error: "Not allowed" };
    try { return { ok: true, file: await makeBackup("manual") }; } catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) }; }
  });
  ipcMain.handle("desktop:backup-restore", async (e) => {
    if (!onBackupPage(e.sender.getURL())) return false;
    void restoreFlow();
    return true;
  });
  // a copy the app server fetched from Google Drive or another place: only from this company's own restore folder
  ipcMain.handle("desktop:backup-restore-file", async (e, file: unknown) => {
    if (!onBackupPage(e.sender.getURL()) || typeof file !== "string") return false;
    if (path.dirname(path.resolve(file)) !== path.resolve(restoreDir()) || !existsSync(file) || restoring) return false;
    void restoreFlow(file);
    return true;
  });
  // the "This backup is locked" window only
  ipcMain.handle("desktop:unlock", async (e, op: { op: "info" } | { op: "open"; passphrase: string } | { op: "cancel" }) => {
    const u = unlocking;
    if (!u || e.sender !== u.win.webContents || !op || typeof op !== "object") return { ok: false };
    if (op.op === "info") return { ok: true, name: path.basename(u.file) };
    if (op.op === "cancel") { u.done(null); return { ok: true }; }
    if (op.op !== "open" || typeof op.passphrase !== "string" || !op.passphrase.trim() || op.passphrase.length > 200) return { ok: false, error: "Type the passphrase" };
    try { u.done(await unlockBackup(u.file, op.passphrase.trim())); return { ok: true }; } catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) }; }
  });
  ipcMain.handle("desktop:backup-folder", async (e, op: unknown) => {
    if (!onBackupPage(e.sender.getURL())) return null;
    const dir = config.backupDir ?? defaultBackupDir();
    if (op === "open") { void shell.openPath(dir); return dir; }
    if (op === "change") {
      const r = await dialog.showOpenDialog(main!, { properties: ["openDirectory", "createDirectory"], defaultPath: dir });
      if (!r.canceled && r.filePaths[0]) { config.backupDir = r.filePaths[0]; saveConfig(config); void buildMenu(); }
      return config.backupDir ?? defaultBackupDir();
    }
    if (op === "pick") { // a folder to copy backups to (USB drive, network folder, a Google Drive folder…)
      const r = await dialog.showOpenDialog(main!, { title: "Choose a folder for backup copies", properties: ["openDirectory", "createDirectory"] });
      return r.canceled ? null : r.filePaths[0] ?? null;
    }
    return dir;
  });
  // a counter the shop PC turned off (its /hub-device screen): choose another setup
  ipcMain.handle("desktop:change-setup", async (e) => {
    if (config.mode !== "client" || !config.shopPc) return false;
    try { const u = new URL(e.sender.getURL()); if (u.origin !== hostOrigin(config.shopPc) || u.pathname !== "/hub-device") return false; } catch { return false; }
    config.mode = null; saveConfig(config); await shutdown(); origin = ""; await start();
    return true;
  });
  // offline activation: the PC code to send us (the activation screen only)
  // the "could not start" screen: try again, open the logs, or stop everything
  ipcMain.handle("desktop:starting", async (e, what: unknown) => {
    if (!isStaticPage(e.sender.getURL())) return false;
    if (what === "retry") void shutdown().catch(() => {}).finally(() => { origin = ""; void start(); });
    else if (what === "logs") void shell.openPath(path.join(app.getPath("userData"), "logs"));
    else if (what === "quit") void forceQuit();
    return true;
  });
  ipcMain.handle("desktop:pc-code", async (e) => (isStaticPage(e.sender.getURL()) ? pcCode() : null));
  // the Companies window / the "Which company?" start screen (static/companies.html, docs/39)
  ipcMain.handle("desktop:companies", async (e, op: { op: "list" } | { op: "open"; id: string } | { op: "add" } | { op: "sync" } | { op: "ask"; on: boolean } | { op: "rename"; id: string; name: string }) => {
    if (!isStaticPage(e.sender.getURL()) || !op || typeof op !== "object") return null;
    if (op.op === "open" && typeof op.id === "string") {
      // the start screen: nothing is open yet
      if (!origin && !databaseUrl && !switching) { if (op.id !== current().id) { setCurrent(op.id); config = loadConfig(); restartAgent(); } else setCurrent(op.id); closeCompaniesWindow(); void start(); }
      else void switchCompany(op.id);
    } else if (op.op === "add") void addNewCompany();
    else if (op.op === "sync") await syncCompanyDetails(companiesWin ?? undefined);
    else if (op.op === "ask") { setAskAtStart(!!op.on); void buildMenu(); }
    else if (op.op === "rename" && typeof op.id === "string" && typeof op.name === "string") { renameCompany(op.id, op.name); setTitle(); void buildMenu(); }
    return companiesView();
  });
  // "Copy PC code" etc. on the app's own screens: a file:// page isn't an app URL, so the page's own clipboard is refused
  ipcMain.handle("desktop:copy", async (e, text: unknown) => {
    if (!isStaticPage(e.sender.getURL()) || typeof text !== "string" || !text || text.length > 8000) return false;
    clipboard.writeText(text);
    return true;
  });
  // the welcome screen's choice — only that page may ask; "the shop PC" = this PC, shared on the Wi-Fi
  ipcMain.handle("desktop:choose-mode", async (e, mode: "local" | "remote", opts?: { share?: boolean }) => {
    if (!isStaticPage(e.sender.getURL()) || (mode !== "local" && mode !== "remote")) return false;
    config.mode = mode;
    if (mode === "local" && opts?.share === true) config.shareOnLan = true;
    saveConfig(config);
    void start();
    return true;
  });
  // the welcome screen: shop PCs already running on this Wi-Fi (any business — the person picks theirs)
  ipcMain.handle("desktop:find-shop-pcs", async (e) => (isStaticPage(e.sender.getURL()) ? findHosts(null, config.shopPc ? [config.shopPc.port] : []) : []));
  // …and "use this PC as a counter of it": checked here, so only a running billing app is ever saved
  ipcMain.handle("desktop:use-shop-pc", async (e, v: { address?: unknown; port?: unknown; name?: unknown }) => {
    if (!isStaticPage(e.sender.getURL())) return { ok: false, error: "Not allowed" };
    const h = { address: String(v?.address ?? "").trim().toLowerCase(), port: Number(v?.port) };
    const r = await checkHost(h, null);
    if (!r.ok) return r;
    config.mode = "client";
    config.shopPc = { name: (r.pc ?? String(v?.name ?? "")).slice(0, 40), ...h, business: r.business };
    saveConfig(config);
    void start();
    return r;
  });
  // Printing › Print website orders… (static/print-agent.html): the website print agent's key
  ipcMain.handle("desktop:print-agent", async (e, op: { op: "get" } | { op: "set"; key: string } | { op: "clear" }) => {
    if (!isStaticPage(e.sender.getURL())) return { ok: false, error: "Not allowed" };
    if (op.op === "set") {
      const key = String(op.key ?? "").trim();
      if (!KEY_FORMAT.test(key)) return { ok: false, error: "That isn't a print-agent key — copy the whole key, starting BOPA-" };
      try { await collectOnce(config.appUrl, key); } catch (err) { return { ok: false, error: (err as Error).message }; }
      saveAgentKey(key); restartAgent();
    } else if (op.op === "clear") { clearAgentKey(); restartAgent(); }
    return { ok: true, hasKey: !!readAgentKey(), site: new URL(config.appUrl).host, status: { ...agentStatus } };
  });
  // the activation screen (static/activate.html): sign-in or key → the website → saved licence → start
  ipcMain.handle("desktop:activate", async (e, input: { method: "login"; email: string; password: string } | { method: "key"; key: string } | { method: "code"; code: string }) => {
    if (!isStaticPage(e.sender.getURL())) return { ok: false, error: "Not allowed" };
    // "code": offline activation — the code we sent back for this PC's PC code (docs/19 §4.3)
    const r = input.method === "code" ? await activateWithCode(String(input.code ?? ""), config.licencePublicKey) : await activateLicence(config.appUrl, input);
    // let the screen say "activated" first; a renewal from the menu goes back to the running app (it re-reads the licence)
    // a company added again that is already on this PC (docs/39): open that one instead
    if (r.ok) setTimeout(() => void openTwinIfAny().then((opened) => { if (!opened) void (databaseUrl && origin ? main!.loadURL(origin) : start()); }), 800);
    return r.ok ? { ok: true, business: r.business, nodeCode: r.nodeCode } : r;
  });
}


/**
 * The shop Wi-Fi port (docs/18 §7d): the saved one (3017 normally), else the first spare that is free. Another program,
 * or Windows reserving ports for Hyper-V / WSL / Docker, can hold 3017; counters look on all of HUB_PORTS.
 */
async function hubPort(): Promise<number> {
  const tries = [config.lanPort, ...HUB_PORTS.filter((p) => p !== config.lanPort)];
  for (const p of tries) {
    if (!(await portFree(p))) continue;
    if (p !== config.lanPort) {
      const was = config.lanPort;
      config.lanPort = p; saveConfig(config);
      void dialog.showMessageBox({ type: "info", message: `The shop Wi-Fi port is now ${p}`,
        detail: `Port ${was} is used by another program on this PC, so other devices now open this PC on port ${p}. Counters find it by themselves; if you typed the address in Settings › Business › Shop PC for offline, change the port there (or press Find), and update links on tablets and TVs.` });
    }
    return p;
  }
  throw new Error(`Ports ${tries.join(", ")} are all used by other programs on this PC — close them, or turn off This PC › Share on shop Wi-Fi`);
}

/**
 * A window load the startup waits for. One that another navigation cut short (ERR_ABORTED: the old app page reloading
 * itself as its server went away, or the next progress step) is no failure — without this, a restart after a crash
 * could stop at "Could not start the app again" with the database already shut down.
 */
const load = (p: Promise<void>) => p.catch((err: unknown) => {
  const e = err as { code?: string; errno?: number };
  if (e?.code === "ERR_ABORTED" || e?.errno === -3) return;
  throw err;
});

/**
 * The files an install needs, one of which is missing while the installer is still writing them: the app opened in the
 * middle of an update found no migrations ("Can't find meta/_journal.json") and a database with no time zones.
 */
function installMissing(): string | null {
  if (!app.isPackaged) return null;
  // PostgreSQL's own files: share/ on Windows, share/postgresql/ on a Mac
  const share = path.join(path.dirname(pgBin("postgres")), "..", "share", ...(process.platform === "win32" ? [] : ["postgresql"]));
  const need = [path.join(serverDir(), "boot.cjs"), path.join(serverDir(), "drizzle", "meta", "_journal.json"), path.join(serverDir(), "app", "server.js"),
    path.join(share, "timezone"), pgBin("postgres")];
  return need.find((f) => !existsSync(f)) ?? null;
}

/** Opened while an update installs: wait for it (up to 3 minutes) instead of starting from half-replaced files. */
async function waitForInstall() {
  for (let i = 0; i < 36 && installMissing(); i++) {
    await load(main!.loadFile(STATIC("starting.html"), { query: { step: "An update is being installed…", detail: "The app starts when it is finished — usually within a minute." } }));
    await new Promise((r) => setTimeout(r, 5_000));
  }
  const missing = installMissing();
  if (missing) throw new Error(`This install is missing files (${missing}) — an update stopped half-way. Download the app again from the download page and install it over this one; the data on this PC stays.`);
}

async function startLocal() {
  await waitForInstall();
  secrets ??= loadSecrets();
  directHost = null;
  // setup D (docs/24 §2): this PC works straight on the business's own database — nothing kept on this PC
  let direct = noLicence() ? null : readDirect();
  const lic = noLicence() ? null : await currentLicence(config.licencePublicKey);
  // it was asked to become the shop PC (docs/40 §5): it downloads the business and keeps it here from now on. The cloud
  // login stays until that is done, so Super admin can still take it back
  const moving = !!direct && lic?.workAs === "hub" && !!readToken() && !!lic.setups?.some((x) => x === "hub_sync" || x === "per_pc");
  if (moving) {
    direct = null;
    if (!config.shareOnLan) { config.shareOnLan = true; saveConfig(config); }
  }
  const share = config.shareOnLan && !moving; // nobody on the Wi-Fi may bill on a copy that is still being downloaded
  if (!direct && lic?.setups?.includes("direct")) {
    // activated by code, or the login was set after activation: the renewal brings it
    await load(main!.loadFile(STATIC("starting.html"), { query: { step: "Getting your business's database login…" } }));
    await renewLicence(config.appUrl).catch(() => false);
    direct = readDirect();
    if (!direct && !lic.setups.some((x) => x === "offline_hub" || x === "hub_sync" || x === "per_pc")) throw new Error("this PC hasn't got your business's database login yet — connect it to the internet and press Try again (or ask us to finish setting up the database)");
  }
  if (direct) return startDirect(direct);
  await load(main!.loadFile(STATIC("starting.html"), { query: { step: "Starting the database…" } }));
  pgPort = await freePort();
  const server = await startPostgres(pgPort, secrets.dbPassword);
  pgServer = server;
  // the first company is in the "postgres" database; each one added since has its own (docs/39)
  const db = dbName();
  if (db !== "postgres") await createCompanyDatabase(server, db);
  databaseUrl = db === "postgres" ? server : companyDatabaseUrl(server, db);
  void main!.loadFile(STATIC("starting.html"), { query: { step: "Updating the database…" } });
  // this PC's sync node is its licence series (S1, S2…; docs/18 §B3a); "L" until it has one (development)
  const node = noLicence() ? null : (await currentLicence(config.licencePublicKey))?.node ?? null;
  await bootDatabase(databaseUrl, node ?? "L");
  void main!.loadFile(STATIC("starting.html"), { query: { step: "Starting the app…" } });
  appPort = share ? await hubPort() : await freePort();
  const licence = noLicence() ? undefined : { file: licenceFile(), publicKey: config.licencePublicKey, machine: await machineHash() };
  const url = await startServer({ databaseUrl, appSecret: secrets.appSecret, jobSecret: secrets.jobSecret, credKey: secrets.credKey, host: share ? "0.0.0.0" : "127.0.0.1", port: appPort, licence, appUrl: config.appUrl, deviceToken: noLicence() ? null : readToken(), gdrive: gdriveClient() });
  origin = new URL(url).origin;
  // the company closed just before (a switch, docs/39 §5): its backup starts now, while this one finishes opening
  const next = afterOpen; afterOpen = null; next?.();
  // tablets and counters on the Wi-Fi find this PC by asking (lan-scan.ts) — no address to type
  if (share) {
    stopDiscovery = answerDiscovery(() => (config.shareOnLan && appPort ? { port: appPort } : null));
    timers.push(setTimeout(() => void warnSecondHost().catch(() => {}), 20_000));
    watchHub(url);
  }
  if (moving) {
    // everything is here (or it was taken back): start once more, now as the shop PC (or on the cloud database)
    await downloadAsShopPc(url);
    await shutdown();
    return startLocal();
  }
  await startSync(url);
  // kitchen tickets of this PC's orders → its network printers (kitchen-orders.md §3)
  timers.push(runLocalPrinting(url, secrets.jobSecret));
  await load(main!.loadURL(url));
  // the light job runner (stock drift check …) — what the cloud's cron worker does online
  const cron = () => void fetch(`${url}/api/cron`, { method: "POST", headers: { Authorization: `Bearer ${secrets!.jobSecret}` } }).catch(() => {});
  timers.push(setInterval(cron, 5 * 60_000));
  // backups (docs/38): the app server says when one is due — the set times of Settings › Backups (a time missed while
  // the PC was off: as soon as it starts), or once a day when none is set. Asked a minute after start, then every 2 min.
  localUrl = url;
  // backups made while this company was closed: now its app server copies them off this PC (docs/38)
  if (config.pendingReports?.length) {
    const list = config.pendingReports;
    config.pendingReports = []; saveConfig(config);
    void (async () => { for (const r of list) if (existsSync(r.path)) await reportBackup(r.path, r.kind); })();
  }
  const backupTick = () => void fetch(`${url}/api/hub/backup?last=${config.lastBackupAt ?? 0}`, { headers: { Authorization: `Bearer ${secrets!.jobSecret}` } })
    .then(async (r) => {
      const plan = r.ok ? await r.json() as { due: boolean; onQuit: boolean } : null;
      if (plan) backupOnQuit = plan.onQuit;
      // the server can't tell (still starting?): the old rule, once a day
      const due = plan ? plan.due : !config.lastBackupAt || Date.now() - config.lastBackupAt >= 20 * 3600_000;
      if (due) await makeBackup("daily");
    })
    .catch((err) => console.error("backup failed", err));
  timers.push(setTimeout(backupTick, 60_000));
  timers.push(setInterval(backupTick, 2 * 60_000));
  // licence: renew now and every 6 hours whenever the website can be reached (the app server re-reads the file).
  // Cloud sync switched on or off for the business (Super admin › Plan › Setup) takes effect here: the app restarts once
  // so sync starts (and downloads) or stops — no one has to close and open it (docs/18 §0 "Changing setup").
  if (!noLicence()) {
    const syncOn = async () => !!(await currentLicence(config.licencePublicKey))?.setups?.some((x) => x === "hub_sync" || x === "per_pc");
    const wasOn = await syncOn();
    let asked = false;
    // docs/39 §12: the company check (start, every hour while online, Company › Sync company details)
    onChecked = async () => {
      const on = await syncOn();
      if (on === wasOn || asked) return;
      asked = true; // once per start; "Later" takes effect when the app is next opened
      const r = await dialog.showMessageBox({ type: "info", buttons: ["Restart now", "Later"], defaultId: 0, cancelId: 1,
        message: on ? "Cloud sync is now on for this business" : "Cloud sync is now off for this business",
        detail: on ? "The app restarts once to start syncing with the website. Finish the bill on screen first." : "The app restarts once and then keeps working on this PC alone. Finish the bill on screen first." });
      if (r.response === 0) await restartLocal();
    };
    scheduleChecks();
  }
}

/**
 * Setup D: the app server runs here on the business's own database, which its other PCs and the website share. No local
 * database, no sync (there is one database), no backups (the database's provider keeps them), no job runner (the
 * website's runs it for every business with its own database). Bill numbers come from the shared database: one series.
 */
async function startDirect(url: string) {
  directHost = new URL(url).host;
  localUrl = ""; backupOnQuit = false;
  await load(main!.loadFile(STATIC("starting.html"), { query: { step: "Connecting to your business's database…" } }));
  await bootDirectDatabase(url);
  databaseUrl = url;
  void main!.loadFile(STATIC("starting.html"), { query: { step: "Starting the app…" } });
  appPort = config.shareOnLan ? await hubPort() : await freePort();
  const licence = { file: licenceFile(), publicKey: config.licencePublicKey, machine: await machineHash() };
  const u = await startServer({ databaseUrl: url, appSecret: secrets!.appSecret, jobSecret: secrets!.jobSecret, credKey: secrets!.credKey, host: config.shareOnLan ? "0.0.0.0" : "127.0.0.1", port: appPort, licence, appUrl: config.appUrl, direct: true, deviceToken: readToken() });
  origin = new URL(u).origin;
  if (config.shareOnLan) { stopDiscovery = answerDiscovery(() => (config.shareOnLan && appPort ? { port: appPort } : null)); watchHub(u); }
  timers.push(runLocalPrinting(u, secrets!.jobSecret));
  await load(main!.loadURL(u));
  // the company check (docs/39 §12) also brings a changed database login: then the app server restarts on the new one
  let asked = false;
  onChecked = async (r) => {
    if (r.now?.workAs === "hub") {
      if (asked) return;
      asked = true;
      const b = await dialog.showMessageBox({ type: "info", buttons: ["Restart now", "Later"], defaultId: 0, cancelId: 1, noLink: true,
        message: "This PC becomes the shop PC",
        detail: "The business is downloaded to this PC and kept here. The app opens again when that is done, which can take several minutes. Finish the bill on screen first. Other PCs can go on billing meanwhile.\n\nLater: it happens when the app is next opened." });
      if (b.response === 0) await restartLocal().catch((err) => dialog.showErrorBox("Could not restart", err instanceof Error ? err.message : String(err)));
      return;
    }
    const now = readDirect();
    if (now && now !== url) void restartLocal().catch((err) => dialog.showErrorBox("Could not restart", err instanceof Error ? err.message : String(err)));
  };
  if (!noLicence()) scheduleChecks();
}

/**
 * Cloud sync (setups B and C, docs/18 §B3b) when the plan includes it: the app server does the work (/api/sync/run);
 * this shell holds the device token and says when. On the first start the business is downloaded before the app opens —
 * an empty PC must never offer to set up a new business of its own.
 */
type SyncRun = { ok: boolean; phase?: "download" | "synced"; pulled?: number; error?: string; busy?: boolean; live?: Live | null; more?: boolean } | null;
const syncOnce = (url: string, token: string, budgetMs?: number): Promise<SyncRun> => fetch(`${url}/api/sync/run`, {
  method: "POST", headers: { Authorization: `Bearer ${secrets!.jobSecret}`, "Content-Type": "application/json" },
  body: JSON.stringify({ appUrl: config.appUrl, token, budgetMs }),
}).then((r) => r.json() as Promise<SyncRun>).catch(() => null);
async function startSync(url: string) {
  const lic = noLicence() ? null : await currentLicence(config.licencePublicKey);
  const token = lic?.setups?.some((x) => x === "hub_sync" || x === "per_pc") ? readToken() : null;
  if (!token) return;
  const once = (budgetMs?: number) => syncOnce(url, token, budgetMs);
  let got = 0;
  // short runs: a PC back online after months has much to send, and must open meanwhile (the rest goes on behind)
  for (let r = await once(20_000); ; r = await once(20_000)) {
    got += r?.pulled ?? 0;
    if (r?.ok && r.phase === "download") { void main!.loadFile(STATIC("starting.html"), { query: { step: `Downloading your business… ${got.toLocaleString()} records` } }); continue; }
    if (r && !r.ok && r.phase === "download") {
      await load(main!.loadFile(STATIC("starting.html"), { query: { error: `Can't download your business yet: ${r.error ?? "no answer"}. Retrying in 30 seconds…` } }));
      await new Promise((ok) => setTimeout(ok, 30_000));
      continue;
    }
    break;
  }
  // near-instant sync (docs/18 §7c): this PC's saves go up within seconds, the website's come down when it pings;
  // the every-5-minutes run is the safety net (every minute while the ping channel is down)
  let running = false, again = false, live: Live | null = null, liveKey = "", liveUp = false, lastRun = Date.now();
  let unlisten: (() => void) | null = null;
  const sync = async () => {
    if (syncPaused) return;
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        if (syncPaused) break;
        again = false;
        const r = await once();
        lastRun = Date.now();
        // more to download or send than one run could do (a big import on the website): carry straight on
        if (r?.ok && r.more) again = true;
        if (r?.live !== undefined) live = r.live ?? null;
        const key = live ? `${live.url}|${live.topic}` : "";
        if (key !== liveKey) {
          unlisten?.(); unlisten = null; liveKey = key; liveUp = false;
          if (live) unlisten = listen(live, () => { again = true; void sync(); }, (up) => { liveUp = up; });
        }
      } while (again);
    } finally { running = false; }
  };
  const pending = () => fetch(`${url}/api/sync/pending`, { headers: { Authorization: `Bearer ${secrets!.jobSecret}` } })
    .then((r) => r.json() as Promise<{ pending?: boolean }>).then((j) => { if (j.pending) void sync(); }).catch(() => {});
  timers.push(setInterval(() => void pending(), 3_000));
  timers.push(setInterval(() => { if (Date.now() - lastRun >= (liveUp ? 5 * 60_000 : 60_000)) void sync(); }, 15_000));
  stopListening = () => { unlisten?.(); unlisten = null; };
  syncNow = () => void sync();
  syncPaused = false;
  void sync();
}

/**
 * A setup D PC on its way to being the shop PC (docs/40 §5): download the whole business, then let go of the cloud
 * database's login. Quikpair is asked again at the end and while it fails: until then the change can be withdrawn.
 */
async function downloadAsShopPc(url: string) {
  const token = readToken()!;
  let got = 0;
  for (;;) {
    const r = await syncOnce(url, token, 20_000);
    got += r?.pulled ?? 0;
    const all = r?.ok === true && !r.busy && r.phase === "synced" && !r.more;
    if (r && !r.ok) await load(main!.loadFile(STATIC("starting.html"), { query: { error: `This PC can't become the shop PC yet: ${r.error ?? "no answer"}. Retrying in 30 seconds. To go on without it, ask us to withdraw the change.` } }));
    else void main!.loadFile(STATIC("starting.html"), { query: { step: `Downloading your business… ${got.toLocaleString()} records` } });
    if (!all && r?.ok && !r.busy) continue;
    const c = await checkWithQuikpair(config.appUrl, config.licencePublicKey).catch(() => null);
    const sure = c?.online && !c.error;
    if (sure && c.now && c.now.workAs !== "hub") return; // withdrawn: the login is still here
    if (sure && all) { saveDirect(null); return; }
    await new Promise((ok) => setTimeout(ok, 30_000));
  }
}
/** This PC becomes a counter: that change runs the last syncs itself (changeToCounter). */
let syncPaused = false;

/**
 * Super admin asked this PC to work on the shop PC from now on (docs/40 §5). Asked at each check with Quikpair until someone
 * here agrees. Its own data stays on this PC, not used; File › Change setup brings it back.
 */
let changing = false;
async function changeToCounter(to: { node: string; name: string | null }) {
  if (changing || switching || config.mode !== "local" || !appPort || !main) return;
  changing = true;
  try {
    const name = to.name ? `${to.name} (${to.node})` : to.node;
    const b = await dialog.showMessageBox(main, { type: "info", buttons: ["Change now", "Later"], defaultId: 0, cancelId: 1, noLink: true,
      message: `This PC becomes a counter of the shop PC ${name}`,
      detail: "From now on this PC works on the shop PC over the shop Wi-Fi, so every bill is in one place. Finish the bill on screen first" +
        (config.shareOnLan ? ", also on tablets that use this PC. Open them on the shop PC afterwards" : "") + ".\n\nLater: you are asked again within an hour." });
    if (b.response !== 0) return;
    const url = `http://127.0.0.1:${appPort}`, auth = { Authorization: `Bearer ${secrets!.jobSecret}`, "Content-Type": "application/json" };
    const me = await checkHost({ address: "127.0.0.1", port: appPort }, null);
    const business = me.ok ? me.business : null;
    const findHub = async () => (business ? (await findHosts(business)).find((h) => h.hub && h.node === to.node) ?? null : null);
    void main.loadFile(STATIC("starting.html"), { query: { step: "Changing to a counter of the shop PC…", detail: "The last bills are being sent." } });
    syncPaused = true;
    if (checkTimer) { clearTimeout(checkTimer); checkTimer = null; } // heard from after the change = a PC of its own again
    checkRun++;
    const r = await becomeCounter({
      findHub,
      copy: directHost ? null : {
        close: async (closed) => (await fetch(`${url}/api/hub/close`, { method: "POST", headers: auth, body: JSON.stringify({ closed }) })).json() as Promise<{ ok: boolean; error?: string }>,
        sync: () => syncOnce(url, readToken()!, 45_000),
        pending: async () => ((await (await fetch(`${url}/api/sync/pending`, { headers: auth })).json()) as { pending?: boolean }).pending !== false,
      },
      report: () => reportCounter(config.appUrl),
    });
    if (!r.ok) {
      syncPaused = false; scheduleChecksLater();
      if (origin) void main.loadURL(origin);
      await dialog.showMessageBox(main, { type: "warning", buttons: ["OK"], message: "This PC was not changed", detail: `${r.error}\n\nIt keeps working as before.` });
      return;
    }
    config.mode = "client";
    config.shopPc = { name: r.hub.name, address: r.hub.address, port: r.hub.port, business };
    saveConfig(config);
    saveDirect(null);
    await shutdown(); origin = ""; syncPaused = false;
    await start();
  } catch (err) {
    syncPaused = false;
    dialog.showErrorBox("This PC could not change over", err instanceof Error ? err.message : String(err));
    if (config.mode === "local") { scheduleChecksLater(); if (origin) void main?.loadURL(origin); }
  } finally { changing = false; }
}
let stopListening: () => void = () => {};
let syncNow: (() => void) | null = null;

/**
 * The shop PC's dashboard (Settings › Shop PC, docs/18 §7h): a health sample every minute (the app server stores it),
 * and the OS checks (sleep, firewall, network, discovery) 15 s after start and every 5 minutes, into hub-status.json.
 */
let probing: Promise<void> | null = null;
function probeNow(): Promise<void> {
  probing ??= (async () => {
    const me = await checkHost({ address: "127.0.0.1", port: appPort }, null).catch(() => null);
    await probeHub({ port: appPort, sharing: config.shareOnLan, business: me?.ok ? me.business : null, lastBackupAt: directHost ? null : config.lastBackupAt,
      backupDir: directHost ? null : config.backupDir ?? defaultBackupDir() });
  })().catch((err) => console.error("hub probe failed", err)).finally(() => { probing = null; });
  return probing;
}
let hubUrl = "";
function watchHub(url: string) {
  hubUrl = url;
  const sample = () => void fetch(`${url}/api/hub/sample`, { method: "POST", headers: { Authorization: `Bearer ${secrets!.jobSecret}` } }).catch(() => {});
  timers.push(setTimeout(sample, 5_000), setInterval(sample, 60_000));
  timers.push(setTimeout(() => void probeNow(), 15_000), setInterval(() => void probeNow(), 5 * 60_000));
}

/**
 * Counter of a shop PC ("client"), while the PC's page can't be loaded: ask it again every 5 s; when it doesn't answer at
 * its address, look for the same business on the Wi-Fi at most every 30 s (the router may have given it a new address).
 */
let clientRetry: NodeJS.Timeout | null = null;
let lastFind = 0;
function retryShopPc(failedUrl: string) {
  if (clientRetry) clearTimeout(clientRetry);
  const waiting = () => config.mode === "client" && !!config.shopPc && !!main && isOfflinePage(main.webContents.getURL());
  const tick = async () => {
    clientRetry = null;
    const pc = config.shopPc;
    if (!pc || !waiting()) return;
    let to: ShopPc | null = (await checkHost(pc, pc.business)).ok ? pc : null;
    if (!to && pc.business && Date.now() - lastFind >= 30_000) {
      lastFind = Date.now();
      const f = (await findHosts(pc.business, [pc.port]))[0];
      if (f) to = { name: f.name || pc.name, address: f.address, port: f.port, business: pc.business };
    }
    if (!waiting()) return;
    if (!to) { clientRetry = setTimeout(() => void tick(), 5_000); return; }
    if (to.address !== pc.address || to.port !== pc.port) {
      config.shopPc = to; saveConfig(config);
      origin = hostOrigin(to);
      new Notification({ title: "Shop PC found", body: `The shop PC is now at ${to.address} — this counter follows it.` }).show();
      void buildMenu();
    }
    const u = new URL(failedUrl);
    void main!.loadURL(hostOrigin(to) + u.pathname + u.search);
  };
  clientRetry = setTimeout(() => void tick(), 1_000);
}

/**
 * The shop PC (local, shared on Wi-Fi): another shop PC of the same business on this Wi-Fi means bills split over two
 * PCs. Asked once per other PC: make this PC a counter of it, or keep both.
 */
async function warnSecondHost() {
  if (config.mode !== "local" || !config.shareOnLan || !appPort) return;
  const me = await checkHost({ address: "127.0.0.1", port: appPort }, null);
  if (!me.ok || !me.business) return;
  const mine = new Set(lanAddresses().map((a) => a.address));
  const other = (await findHosts(me.business)).find((h) => !(mine.has(h.address) && h.port === appPort));
  if (!other || config.mode !== "local") return;
  const key = `${other.address}:${other.port}`;
  if (config.secondHostSeen === key) return;
  const r = await dialog.showMessageBox({ type: "warning", title: "Two shop PCs", noLink: true, defaultId: 1, cancelId: 1,
    message: `Another shop PC is already running this business on this Wi-Fi: ${pcLabel(other)}`,
    detail: "Usually one PC per Wi-Fi is the shop PC and the others are its counters, so every bill is in one place.\n\n" +
      "Make this PC a counter of it? This PC's own data stays on it, not deleted — choose File › Change setup to come back.",
    buttons: [`Make this PC a counter of ${other.name || other.address}`, "Keep this PC as a shop PC too"] });
  config.secondHostSeen = key; saveConfig(config);
  if (r.response !== 0) return;
  config.mode = "client";
  config.shopPc = { name: other.name, address: other.address, port: other.port, business: other.business ?? me.business };
  saveConfig(config);
  await shutdown(); origin = ""; await start();
}

async function start() {
  if (!main) createWindow();
  setCurrent(current().id); // "Opened …" in the Companies window
  try {
    if (config.mode === "remote") {
      if (!current().bid) describe({ name: `Website — ${new URL(config.appUrl).host}` });
      origin = new URL(config.appUrl).origin;
      fallback ??= startFallback({
        appUrl: config.appUrl, hosts: () => config.offlineHosts, window: () => main,
        offlinePage: (query) => void main?.loadFile(STATIC("offline.html"), { query }),
        isOfflinePage,
        changed: () => void buildMenu(),
      });
      await main!.loadURL(config.appUrl).catch(() => { /* did-fail-load shows the offline screen / the shop PC */ });
    }
    else if (config.mode === "client" && config.shopPc) {
      if (!current().bid) describe({ name: `Counter of ${pcLabel(config.shopPc)}` });
      origin = hostOrigin(config.shopPc);
      await main!.loadURL(origin).catch(() => { /* did-fail-load: the offline screen, and the shop PC is looked for */ });
    }
    else if (config.mode === "local") {
      // a PC must be activated before it runs the business here (docs/19 §4)
      if (!noLicence()) {
        if (!config.licencePublicKey) throw new Error("This build has no licence key (app.json licencePublicKey) — it can't be activated");
        const lic = await currentLicence(config.licencePublicKey);
        if (!lic) { await main!.loadFile(STATIC("activate.html"), { query: { site: new URL(config.appUrl).host } }); await buildMenu(); return; }
        describe({ name: lic.business, bid: lic.bid }); // the list shows the business by its name (docs/39)
        noteStanding(standingOf(lic), false); // plan, valid until, read-only — for the Companies window (docs/39 §12)
      }
      await startLocal();
    }
    else await main!.loadFile(STATIC("welcome.html"));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    void main?.loadFile(STATIC("starting.html"), { query: { error: msg } });
  }
  setTitle();
  await buildMenu();
}

// ───────────────────────────── companies on this PC (docs/39) ─────────────────────────────

let switching = false;
/** Is the open company set up (chosen how this PC works for it, and activated when it keeps its data here)? */
async function setUp(): Promise<boolean> {
  if (!config.mode) return false;
  if (config.mode !== "local" || noLicence()) return true;
  return !!(await currentLicence(config.licencePublicKey)) || !!readDirect();
}

/** Everything that belonged to the open company is let go (its server and database are already stopped). */
function forgetOpenCompany() {
  origin = ""; databaseUrl = ""; pgServer = ""; localUrl = ""; directHost = null; backupOnQuit = false; secrets = null; pgPort = 0; appPort = 0;
}

/** Set by a switch: back up the company just closed once the next one's database runs (startLocal). */
let afterOpen: (() => void) | null = null;
/** Will this company run its database on this PC when opened (its saved setup)? */
const runsHere = (c: Company) => readConfigIn(folderOf(c)).mode === "local" && process.env.DESKTOP_MODE !== "remote";

/**
 * Close the open company and open another (docs/39 §5): devices on the Wi-Fi are warned, then the other company starts
 * as it would at the app's start. A plain switch offers *Back up … * when the last backup is over an hour old: it runs in
 * the background once the other company is open (backupClosedCompany) — before closing only when that company doesn't
 * run a database here. Adding a company (`ask: false`) backs nothing up: the new company has a database of its own and
 * never touches the old one's; its daily backup goes on as usual. A backup still running is finished first.
 */
async function switchCompany(id: string, opts: { ask?: boolean } = {}) {
  if (switching || id === current().id) return;
  const from = current();
  const to = companies().find((c) => c.id === id);
  if (!to) return;
  const running = config.mode === "local" && !!databaseUrl;
  let backup = opts.ask !== false && running && !directHost && Date.now() - (config.lastBackupAt ?? 0) > 3_600_000;
  const later = runsHere(to);
  if (opts.ask !== false && running) {
    const r = await dialog.showMessageBox(main!, { type: config.shareOnLan ? "warning" : "question", buttons: [`Open ${to.name}`, "Cancel"], defaultId: 0, cancelId: 1, noLink: true,
      message: `Close ${from.name} and open ${to.name}?`,
      detail: (config.shareOnLan ? `Counters and tablets using ${from.name} on the shop Wi-Fi can't use it until it is opened again here — finish their bills first.\n\n` : "")
        + `Finish the bill on screen first. ${from.name} stays on this PC with all its data.`,
      checkboxLabel: backup ? (later ? `Back up ${from.name} (in the background, once ${to.name} is open)` : `Back up ${from.name} first`) : undefined, checkboxChecked: backup });
    if (r.response !== 0) return;
    backup = backup && r.checkboxChecked;
  }
  switching = true; void buildMenu();
  try {
    // a backup still running (the daily one, or of a company closed before) — or of the very company being opened
    await waitForBackups((name) => `Finishing the backup of ${name}…`);
    const wasSetUp = await setUp();
    if (backup && !later) await backupWithProgress(`Backing up ${from.name}…`, "quit").catch((err) => console.error("backup before switching failed", err));
    await load(main!.loadFile(STATIC("starting.html"), { query: { step: `Closing ${from.name}…` } }));
    await shutdown();
    forgetOpenCompany();
    dropIfNotSetUp(from.id, wasSetUp); // a company added and never set up isn't kept
    setCurrent(id);
    config = loadConfig();
    restartAgent();
    await load(main!.loadFile(STATIC("starting.html"), { query: { step: `Opening ${to.name}…` } }));
  } finally { switching = false; }
  closeCompaniesWindow();
  if (backup && later) afterOpen = () => backupClosedCompany(from, to.name);
  await start();
  // the other company didn't get as far as its database (not activated yet, could not start…): say so now
  if (afterOpen) { const next = afterOpen; afterOpen = null; next(); }
}

/** Company › Add a company…: a new, empty company opens on the welcome screen (then activation and setup as usual). */
async function addNewCompany() {
  if (switching) return;
  const running = config.mode === "local" && !!databaseUrl;
  if (running) {
    const r = await dialog.showMessageBox(main!, { type: "question", buttons: ["Add a company", "Cancel"], defaultId: 0, cancelId: 1, noLink: true,
      message: "Add another company to this PC?",
      detail: `${current().name} is closed first and stays on this PC with all its data. The new company gets its own data, licence, users and backups — you'll need its activation key (or its business account).` });
    if (r.response !== 0) return;
  }
  const c = addCompany();
  await switchCompany(c.id, { ask: false });
}

/** After activating a company that is already on this PC (the same business): open that one instead. */
async function openTwinIfAny(): Promise<boolean> {
  if (noLicence()) return false;
  const lic = await currentLicence(config.licencePublicKey);
  const t = lic ? twin(lic.bid) : null;
  if (!t) return false;
  await dialog.showMessageBox(main!, { type: "info", message: `${lic!.business} is already on this PC`, detail: "Its data, users and backups are there — it opens now." });
  const added = current();
  // the copy just made has no data of its own: forget it (its licence is the same PC's slot as the other's)
  await switchCompany(t.id, { ask: false });
  dropIfNotSetUp(added.id, false);
  await buildMenu();
  return true;
}

let companiesWin: BrowserWindow | null = null;
/** Company › Companies…: the list in a window of its own (static/companies.html). */
function openCompaniesWindow() {
  if (companiesWin) { companiesWin.focus(); return; }
  companiesWin = new BrowserWindow({ width: 760, height: 640, parent: main ?? undefined, title: "Companies on this PC", autoHideMenuBar: true, webPreferences: webPreferences() });
  companiesWin.on("closed", () => { companiesWin = null; });
  void companiesWin.loadFile(STATIC("companies.html"));
}
function closeCompaniesWindow() { companiesWin?.close(); companiesWin = null; }

/** The list for the Companies window: what each is and how it is doing, from its own folder. */
// ───────────────────────────── the company check with Quikpair (docs/39 §12, V1) ─────────────────────────────
// At every start, every hour while online (every 5 minutes after a failed try, so it runs soon after the internet comes
// back), and on Company › Sync company details. Changes made in Super admin — plan, modules, limits, validity, block,
// setup — arrive in the licence; the app server reads it on every request, so they apply without a restart.
let checkTimer: NodeJS.Timeout | null = null;
let checkRun = 0;
let syncing = false;
let onChecked: ((r: CheckResult) => void | Promise<void>) | null = null;

async function checkCompany(): Promise<CheckResult | null> {
  if (noLicence() || config.mode !== "local" || !config.licencePublicKey) return null;
  const r = await checkWithQuikpair(config.appUrl, config.licencePublicKey);
  if (r.now) {
    noteStanding(standingOf(r.now), r.online && !r.error);
    if (current().bid == null || r.now.bid === current().bid) describe({ name: r.now.business, bid: r.now.bid }); // renamed in Super admin
  }
  if (r.renewed) { setTitle(); await onChecked?.(r); }
  if (r.counter) void changeToCounter(r.counter);
  return r;
}

const scheduleChecksLater = () => scheduleChecks(3600_000);
function scheduleChecks(first = 0) {
  const run = ++checkRun;
  const tick = async () => {
    const r = await checkCompany().catch(() => null);
    if (run !== checkRun) return; // the company was closed meanwhile
    checkTimer = setTimeout(() => void tick(), r?.online ? 3600_000 : 5 * 60_000);
  };
  if (first) checkTimer = setTimeout(() => void tick(), first); else void tick();
}

/** Company › Sync company details (and Sync now on the Companies window): check now and say what was found. */
async function syncCompanyDetails(parent?: BrowserWindow) {
  const win = parent ?? main;
  if (!win || syncing || changing) return;
  const name = current().name;
  const info = (message: string, detail: string, type: "info" | "warning" = "info") => dialog.showMessageBox(win, { type, message, detail, buttons: ["OK"], noLink: true });
  if (config.mode === "remote") { await info(`${name} opens the website`, "Its details are always the website's own — there is nothing to sync on this PC."); return; }
  if (config.mode === "client") { await info(`${name} is a counter of the shop PC`, "The shop PC checks the company with Quikpair. Use Sync company details there."); return; }
  if (config.mode !== "local") { await info("Nothing to sync yet", "Choose how this PC is used first."); return; }
  if (noLicence()) { await info("No licence in this run", "This development run has no licence (DESKTOP_NO_LICENCE) — there is nothing to check."); return; }
  for (;;) {
    syncing = true; void buildMenu();
    let r: CheckResult | null;
    try { r = await checkCompany(); } finally { syncing = false; void buildMenu(); }
    if (changing) return; // it is being asked to become a counter: that question is on the screen
    const lic = r?.now ?? null;
    if (!r || !lic) { await info(`${name} isn't activated on this PC`, "Activate it with its activation key or the business account.", "warning"); return; }
    const st = standingOf(lic);
    const summary = [`Plan: ${lic.plan}`, `Valid until: ${fmtDay(lic.paidUntil)}`, `Setup: ${st.setup}`, ...(r.pcs ? [`PCs: ${r.pcs.used} of ${r.pcs.allowed ?? "any number"} used`] : [])].join("\n");
    if (!r.online) {
      const b = await dialog.showMessageBox(win, { type: "warning", buttons: ["Try again", "Close"], defaultId: 0, cancelId: 1, noLink: true,
        message: "Can't reach Quikpair",
        detail: st.state === "valid"
          ? `This PC isn't online. ${lic.business} keeps working normally.\n\nLast checked: ${ago(current().checkedAt)}\nCheck by: ${fmtDay(lic.renewBy)} — then it keeps working until ${fmtDay(lic.graceUntil)}, then read-only.`
          : st.state === "grace"
            ? `This PC isn't online. ${lic.business} works until ${fmtDay(lic.graceUntil)}, then becomes read-only — connect to the internet before then.\n\nLast checked: ${ago(current().checkedAt)}`
            : `This PC isn't online, and ${lic.business} is read-only on its last licence. Connect to the internet and try again.\n\nLast checked: ${ago(current().checkedAt)}` });
      if (b.response === 0) continue;
      return;
    }
    if (r.error) { await info(`Quikpair couldn't check ${lic.business}`, `${r.error}\n\nIt keeps working on its licence until ${fmtDay(lic.graceUntil)}.`, "warning"); return; }
    if (st.state === "read_only") {
      const why = lic.status === "suspended" ? "Quikpair has suspended this company's plan." : lic.status === "revoked" ? "This PC has been removed from the company." : "The company's plan has ended.";
      await info(`${lic.business} is read-only`, `${why} New bills, payments and changes are off. Everything can still be viewed, printed, exported and backed up.\n\nAsk Quikpair support to renew it, then use Sync company details again.`, "warning");
      return;
    }
    const changed = changesBetween(r.was, lic);
    if (changed.length) await info("Company details updated", `${changed.join("\n")}\n\n${summary}\n\nAlready in use — the next screen you open shows it.`);
    else await info(`${lic.business} is up to date`, `${summary}\n\nChecked with Quikpair just now. It checks by itself every hour while online.`);
    return;
  }
}

async function companiesView() {
  const r = registry();
  return { askAtStart: r.askAtStart, current: r.current, opening: switching, companies: r.companies.map((c) => ({
    id: c.id, name: c.name, legacy: !!c.legacy, lastOpenedAt: c.lastOpenedAt, addedAt: c.addedAt, open: c.id === r.current && !!(origin || databaseUrl),
    // docs/39 §12: plan, valid until, read-only, and the last check with Quikpair
    plan: c.standing?.plan ?? null, validUntil: c.standing ? fmtDay(c.standing.paidUntil) : null, state: c.standing?.state ?? null,
    checked: c.standing ? ago(c.checkedAt) : null, canSync: c.id === r.current && config.mode === "local" && !noLicence() && !!c.standing,
  })), syncing };
}

function stopTimers() { timers.forEach(clearInterval); timers.length = 0; checkRun++; if (checkTimer) clearTimeout(checkTimer); checkTimer = null; onChecked = null; syncNow = null; hubUrl = ""; if (clientRetry) clearTimeout(clientRetry); clientRetry = null; stopListening(); fallback?.stop(); fallback = null; stopDiscovery(); stopDiscovery = () => {}; }

async function shutdown() {
  stopTimers();
  await waitForBackups(); // stopping the database would break a backup still running
  await stopServer();
  await stopPostgres();
}

/**
 * Hard stop (File › Force stop and quit, the "could not start" screen's Quit, or a normal quit that hangs): the app
 * server and the database are ended at once and the app exits — for when something is stuck.
 */
async function forceQuit() {
  quitting = true;
  stopTimers();
  killServer();
  await Promise.race([killPostgres(), new Promise((r) => setTimeout(r, 25_000))]);
  app.exit(0);
}

/**
 * The app server stopped by itself (out of memory, an error nothing caught): this PC, its counters and tablets would
 * only see failed pages until someone quit and reopened the app. Start it again once; a second stop within two minutes
 * is shown instead of looping.
 */
let lastCrashAt = 0;
onServerCrash((code) => {
  if (quitting) return;
  const again = Date.now() - lastCrashAt < 120_000;
  lastCrashAt = Date.now();
  if (again) { dialog.showErrorBox("The app keeps stopping", `The app server stopped again (code ${code ?? "?"}). Quit and open the app again; if it keeps happening, the reason is in server.log (Help › Open logs folder).`); return; }
  void main?.loadFile(STATIC("starting.html"), { query: { step: "The app stopped — starting it again…" } });
  void restartLocal().catch((err) => { console.error("restart after crash failed", err); dialog.showErrorBox("Could not start the app again", err instanceof Error ? err.message : String(err)); });
});

/** Restart the local database and server (after turning Wi-Fi sharing on / off). */
async function restartLocal() {
  await shutdown();
  await startLocal();
  await buildMenu();
}

/** Replace this PC's data with a backup: a fresh backup of the current data is taken first, so it can be undone. */
// the "This backup is locked" window (static/unlock.html): it asks the passphrase until the file opens or it is closed
let unlocking: { win: BrowserWindow; file: string; done: (opened: string | null) => void } | null = null;
function askPassphrase(file: string): Promise<string | null> {
  return new Promise((resolve) => {
    const win = new BrowserWindow({ width: 480, height: 330, parent: main ?? undefined, modal: true, resizable: false, title: "This backup is locked", autoHideMenuBar: true, webPreferences: webPreferences() });
    let opened: string | null = null;
    unlocking = { win, file, done: (f) => { opened = f; win.close(); } };
    win.on("closed", () => { unlocking = null; resolve(opened); });
    void win.loadFile(STATIC("unlock.html"));
  });
}

let restoring = false;
/**
 * Replace this PC's data with a backup: `given` = a copy the app server fetched from a place (docs/38 §14), else the file
 * dialog. A locked one asks its passphrase first. The current data is always backed up before.
 */
async function restoreFlow(given?: string) {
  if (restoring) return;
  restoring = true;
  let stopped = false;
  try {
    let file = given;
    if (!file) {
      const pick = await dialog.showOpenDialog({ title: "Choose a backup", defaultPath: config.backupDir ?? defaultBackupDir(), filters: [{ name: "Billing backup", extensions: ["gz", "locked"] }], properties: ["openFile"] });
      file = pick.filePaths[0];
      if (pick.canceled || !file) return;
    }
    const plain = isLocked(file) ? await askPassphrase(file) : file;
    if (!plain) return;
    const ok = await dialog.showMessageBox({ type: "warning", buttons: ["Restore", "Cancel"], cancelId: 1, defaultId: 1, message: `Replace all data on this PC with ${path.basename(file)}?`, detail: "Everything entered after that backup is replaced. A backup of the current data is saved first." });
    if (ok.response !== 0) return;
    const safety = await backupNow(config.backupDir ?? defaultBackupDir(), databaseUrl, file);
    config.lastBackupAt = Date.now(); saveConfig(config);
    await reportBackup(safety, "restore");
    stopTimers(); // no scheduled backup or job may run while the tables are being replaced
    stopped = true;
    await stopServer();
    void main?.loadFile(STATIC("starting.html"), { query: { step: "Restoring the backup…" } });
    await restoreFrom(plain, databaseUrl);
    await restartLocal();
    void dialog.showMessageBox({ type: "info", message: "Backup restored", detail: `Sign in as you did when the backup was made. The data before restoring was saved as ${path.basename(safety)}.` });
  } catch (err) {
    dialog.showErrorBox("Restore failed", err instanceof Error ? err.message : String(err));
    if (stopped) await restartLocal().catch(() => {});
  } finally { restoring = false; clearRestoreDir(); }
}

async function buildMenu() {
  const printers = main ? await main.webContents.getPrintersAsync() : [];
  const pick = (key: "receiptPrinter" | "documentPrinter"): MenuItemConstructorOptions[] => [
    { label: "Ask every time", type: "radio", checked: !config[key], click: () => { config[key] = null; saveConfig(config); } },
    { type: "separator" },
    ...printers.map((p): MenuItemConstructorOptions => ({ label: p.displayName || p.name, type: "radio", checked: config[key] === p.name, click: () => { config[key] = p.name; saveConfig(config); } })),
  ];
  const local = config.mode === "local";
  const mac = process.platform === "darwin";
  const u = updateState();
  // remote mode: where this counter works now, and the shop PC it falls back to (docs/18 §7d)
  const shopPc: MenuItemConstructorOptions[] = config.mode === "client" && config.shopPc ? [
    { label: `Counter of the shop PC ${pcLabel(config.shopPc)}`, enabled: false },
    { type: "separator" },
  ] : config.mode === "remote" ? [
    { label: fallback?.status() ?? "Shop PC for offline", enabled: false },
    { label: "Switch to the shop PC now", enabled: !!config.offlineHosts?.enabled && !!config.offlineHosts.hosts.length && !fallback?.origin(), click: () => void fallback?.toHostNow() },
    { label: "Back to the website now", enabled: !!fallback?.origin(), click: () => fallback?.toWebsiteNow() },
    { type: "separator" },
  ] : [];
  const shop: MenuItemConstructorOptions[] = local ? [{ label: "This PC", submenu: [
    { label: "Share on shop Wi-Fi (hub)", type: "checkbox", checked: config.shareOnLan, click: async (item) => {
      config.shareOnLan = item.checked; saveConfig(config);
      try { await restartLocal(); } catch (err) { void dialog.showErrorBox("Could not restart", err instanceof Error ? err.message : String(err)); }
    } },
    // address + QR code for tablets, other PCs and the TV (Settings › Shop Wi-Fi)
    { label: "Address and QR code for other devices…", enabled: config.shareOnLan, click: () => { if (origin) void main?.loadURL(`${origin}/settings/shop-wifi`); } },
    // health, the devices on the Wi-Fi and network checks (docs/18 §7h)
    { label: "Sync with the website…", click: () => { if (origin) void main?.loadURL(`${origin}/settings/sync`); } },
    { label: "Shop PC dashboard…", enabled: config.shareOnLan, click: () => { if (origin) void main?.loadURL(`${origin}/settings/shop-pc`); } },
    { type: "separator" },
    ...(directHost ? [
      { label: `Works on your database: ${directHost}`, enabled: false },
      { label: "Backups: kept by your database provider", enabled: false },
      { type: "separator" },
      { label: "Renew licence without internet…", click: () => void main?.loadFile(STATIC("activate.html"), { query: { site: new URL(config.appUrl).host, tab: "code" } }) },
    ] as MenuItemConstructorOptions[] : localBackupItems()),
  ] }] : [];
  function localBackupItems(): MenuItemConstructorOptions[] { return [
    { label: "Back up now", click: () => void makeBackup("manual")
      .then((f) => void dialog.showMessageBox({ type: "info", message: "Backup saved", detail: `${f}\n\nCopies to the places in Settings › Backups go up in the background.` }))
      .catch((err) => dialog.showErrorBox("Backup failed", err instanceof Error ? err.message : String(err))) },
    { label: "Backup settings…", click: () => { if (origin) void main?.loadURL(`${origin}/settings/backups`); } },
    { label: "Choose backup folder…", click: async () => {
      const r = await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"], defaultPath: config.backupDir ?? defaultBackupDir() });
      if (!r.canceled && r.filePaths[0]) { config.backupDir = r.filePaths[0]; saveConfig(config); void buildMenu(); }
    } },
    { label: "Open backup folder", click: () => void shell.openPath(config.backupDir ?? defaultBackupDir()) },
    { label: "Restore from backup…", click: () => void restoreFlow() },
    { type: "separator" },
    { label: "Renew licence without internet…", click: () => void main?.loadFile(STATIC("activate.html"), { query: { site: new URL(config.appUrl).host, tab: "code" } }) },
    { label: config.lastBackupAt ? `Last backup: ${new Date(config.lastBackupAt).toLocaleString()}` : "No backup yet", enabled: false },
  ]; }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: "appMenu" } as MenuItemConstructorOptions] : []),
    { label: "File", submenu: [
      { label: "Home", accelerator: "CmdOrCtrl+Shift+H", click: () => { const o = fallback?.origin() ?? origin; if (o) void main?.loadURL(o); } },
      { type: "separator" },
      ...shopPc,
      { label: "Change setup (shop PC / counter / website)…", click: async () => {
        const r = await dialog.showMessageBox({ type: "question", buttons: ["Change", "Cancel"], cancelId: 1, message: "Choose again how this PC is used — the shop PC, a counter of the shop PC, or the website?", detail: "Nothing is deleted: this PC's data stays and comes back when you choose \"This PC\" again." });
        if (r.response !== 0) return;
        config.mode = null; saveConfig(config); await shutdown(); origin = ""; await start();
      } },
      { type: "separator" }, mac ? { role: "close" } : { role: "quit" },
      { label: "Force stop and quit", accelerator: "CmdOrCtrl+Shift+Q", click: () => void forceQuit() },
    ] },
    { role: "editMenu" },
    { label: "View", submenu: [{ role: "reload" }, { role: "forceReload" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }, ...(app.isPackaged ? [] : [{ role: "toggleDevTools" } as MenuItemConstructorOptions])] },
    // docs/39: the companies on this PC — only here, in the desktop window's menu (never in the app's own screens)
    { label: "Company", submenu: [
      // a backup in the background (docs/39 §5, docs/38): how far it has got, or why it failed
      ...(backupStatus ? [
        { label: statusText(backupStatus), enabled: false },
        ...(backupStatus.state === "failed" ? [{ label: "Hide the backup message", click: () => setBackupStatus(null) }] : []),
        { type: "separator" },
      ] as MenuItemConstructorOptions[] : []),
      ...companies().map((c): MenuItemConstructorOptions => ({ label: c.name, type: "checkbox", checked: c.id === current().id, enabled: !switching,
        click: (item) => { item.checked = c.id === current().id; void switchCompany(c.id); } })),
      { type: "separator" },
      { label: "Sync company details", enabled: !switching && !syncing, click: () => void syncCompanyDetails() },
      { type: "separator" },
      { label: "Companies…", accelerator: "CmdOrCtrl+Shift+O", click: () => openCompaniesWindow() },
      { label: "Add a company…", enabled: !switching, click: () => void addNewCompany() },
      { type: "separator" },
      { label: "When the app starts", submenu: [
        { label: "Open the last company", type: "radio", checked: !registry().askAtStart, click: () => { setAskAtStart(false); void buildMenu(); } },
        { label: "Ask which company", type: "radio", checked: registry().askAtStart, click: () => { setAskAtStart(true); void buildMenu(); } },
      ] },
    ] },
    ...shop,
    { label: "Printers", submenu: [
      { label: "Receipt printer (80 mm)", submenu: pick("receiptPrinter") },
      { label: "Invoice / report printer (A4)", submenu: pick("documentPrinter") },
      { type: "separator" },
      { label: "Refresh printer list", click: () => void buildMenu() },
      { type: "separator" },
      { label: "Print website orders (kitchen)…", click: () => openPrintAgent() },
    ] },
    { role: "windowMenu" },
    { role: "help", submenu: [
      { label: `Version ${app.getVersion()}`, enabled: false },
      { label: "Open logs folder", click: () => void shell.openPath(path.join(app.getPath("userData"), "logs")) },
      ...(u.state === "ready" ? [{ label: `Restart to install version ${u.version}`, click: () => restartToUpdate() }] : []),
      { label: u.state === "downloading" ? `Downloading version ${u.version} — ${u.percent}%…` : "Check for updates", enabled: app.isPackaged, click: () => checkNow() },
    ] },
  ]));
}

/**
 * Update ready (updates.ts): close cleanly — database first — then let the installer run. The window says what is
 * happening until the app closes; the installer then shows its own progress and opens the app again (installer.nsh).
 */
let installing = false;
function restartToUpdate() {
  if (installing) return;
  installing = true;
  closeUpdateWindow();
  const u = updateState();
  const version = u.state === "ready" ? ` version ${u.version}` : " the update";
  void main?.loadFile(STATIC("starting.html"), { query: { step: `Installing${version}…`, detail: "The app closes, the installer shows its progress, and the app opens again by itself in about a minute. Please don't open it in the meantime." } });
  // let the screen show before the database stops
  setTimeout(() => app.quit(), 800);
}

// One copy at a time: a second launch brings the open window forward (two copies would fight over the database).
// development: DESKTOP_PROFILE=<name> runs with a separate data folder (its own database, licence and settings)
if (!app.isPackaged && process.env.DESKTOP_PROFILE && /^[a-z0-9-]{1,20}$/.test(process.env.DESKTOP_PROFILE)) {
  app.setPath("userData", path.join(app.getPath("appData"), `${app.getName()}-${process.env.DESKTOP_PROFILE}`));
}
// the shop PCs a counter may fall back to are plain http on the Wi-Fi: treat them as secure so the scale (Web Serial)
// works there too. Read at start, before Electron is ready — an address added later takes effect on the next start.
{
  const c = loadConfig();
  const h = c.offlineHosts;
  // …and the shop PC this PC is a counter of ("client" mode): without it the counter has no scale, camera scan or copy buttons
  const origins = new Set([...(h?.enabled ? h.hosts.map(hostOrigin) : []), ...(c.mode === "client" && c.shopPc ? [hostOrigin(c.shopPc)] : [])]);
  if (origins.size) app.commandLine.appendSwitch("unsafely-treat-insecure-origin-as-secure", [...origins].join(","));
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => { if (main) { if (main.isMinimized()) main.restore(); main.focus(); } });
  app.on("web-contents-created", (_e, wc) => lockDown(wc));
  app.whenReady().then(async () => {
    if (process.platform === "win32") app.setAppUserModelId("com.quikpair.billing"); // electron-builder.yml appId: Windows shows notifications only for a known app
    config = loadConfig();
    permissions();
    // this PC's id on every request to a shop PC: as its counter, or a website counter falling back to it (docs/18 §7h)
    sendDeviceId((url) => {
      try {
        const o = new URL(url).origin;
        return (config.mode === "client" && !!config.shopPc && o === hostOrigin(config.shopPc)) || (config.mode === "remote" && fallback?.origin() === o);
      } catch { return false; }
    });
    ipc();
    restartAgent();
    // docs/39: "Ask which company" when the app starts (two or more companies on this PC)
    if (registry().askAtStart && companies().length > 1) { createWindow(); await main!.loadFile(STATIC("companies.html"), { query: { start: "1" } }); await buildMenu(); }
    else await start();
    startUpdates({ window: () => main, changed: () => void buildMenu(), restart: restartToUpdate, downloadPage: `${config.appUrl.replace(/\/+$/, "")}/download`,
      page: STATIC("update.html"), webPreferences });
    app.on("activate", () => { if (!main) { createWindow(); if (origin) void main!.loadURL(origin); } });
  });
  // the database is shut down cleanly before the app exits
  app.on("before-quit", (e) => {
    if (quitting) return;
    e.preventDefault(); quitting = true;
    void (async () => {
      // a backup running in the background (of a company closed before, or the daily one) finishes first, on the
      // "Backing up…" screen — the database can't stop under it. Half an hour at most, then the stop below goes on.
      await Promise.race([waitForBackups((name) => `Finishing the backup of ${name} before closing…`).catch(() => {}), new Promise((r) => setTimeout(r, 30 * 60_000))]);
      // Settings › Backups › "also back up when the app is closed" (docs/38): at most once an hour, never while updating
      const quitBackup = !installing && backupOnQuit && !!localUrl && Date.now() - (config.lastBackupAt ?? 0) > 3_600_000;
      // a clean stop that takes longer than a minute (five with the backup) is stuck: stop hard
      const stuck = setTimeout(() => void forceQuit(), quitBackup ? 5 * 60_000 : 60_000);
      try {
        if (quitBackup) await (main ? backupWithProgress("Backing up before closing…", "quit") : makeBackup("quit")).catch((err) => console.error("backup on close failed", err));
        await shutdown().catch((err) => console.error("stop on close failed", err));
      } finally {
        clearTimeout(stuck);
        if (!installing) app.exit(0);
        else {
          // the database is down: now the installer may replace the app. Not silent: its window shows the progress, and
          // it starts the app again when done (build/installer.nsh)
          autoUpdater.quitAndInstall(false, true);
          setTimeout(() => app.exit(0), 15_000);
        }
      }
    })();
  });
  app.on("window-all-closed", () => { if (process.platform !== "darwin" || config.mode === "local") app.quit(); });
}
