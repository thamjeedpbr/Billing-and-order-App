import { app, BrowserWindow, Menu, dialog, ipcMain, session, shell, type MenuItemConstructorOptions, type WebContents } from "electron";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { autoUpdater } from "electron-updater";
import { loadConfig, saveConfig, type DesktopConfig } from "./config";
import { loadSecrets, type Secrets } from "./secrets";
import { startPostgres, stopPostgres } from "./postgres";
import { bootDatabase, freePort, startServer, stopServer } from "./server";
import { backupNow, defaultBackupDir, restoreFrom } from "./backup";
import { listen, type Live } from "./realtime";
import { agentStatus, clearAgentKey, collectOnce, KEY_FORMAT, readAgentKey, runLocalPrinting, saveAgentKey, startAgent } from "./print-agent";
import { activate as activateLicence, activateWithCode, currentLicence, licenceFile, machineHash, pcCode, readToken, renew as renewLicence } from "./licence";

/**
 * Desktop app (docs/18-desktop-offline.md).
 * - mode "local" (B2, setup A): this PC runs Postgres + the app server; works with no internet; with "Share on shop
 *   Wi-Fi" other PCs / tablets open http://<this PC>:3017.
 * - mode "remote" (B1): the website in a window, with silent printing and the scale.
 * First launch asks which (static/welcome.html). Pages get no Node — only window.desktop from preload.ts.
 */

let config: DesktopConfig;
let secrets: Secrets | null = null;
let main: BrowserWindow | null = null;
let origin = "";          // the app's origin: the website, or this PC's own server
let pgPort = 0, appPort = 0, databaseUrl = "";
let quitting = false;
const timers: NodeJS.Timeout[] = [];

const STATIC = (f: string) => path.join(__dirname, "..", "static", f);
const isStaticPage = (url: string) => ["offline.html", "welcome.html", "starting.html", "activate.html", "print-agent.html"].some((f) => url.split("?")[0] === pathToFileURL(STATIC(f)).href);
// development only: run the local app without activating (never in an installed build)
const noLicence = () => !app.isPackaged && process.env.DESKTOP_NO_LICENCE === "1";
const isAppUrl = (url: string) => {
  try {
    const u = new URL(url);
    if (!origin) return false;
    if (u.origin === origin) return true;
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
    if (!isMainFrame || code === -3 || !isAppUrl(url) || config.mode !== "remote") return;
    void wc.loadFile(STATIC("offline.html"), { query: { url } });
  });
}

function createWindow() {
  main = new BrowserWindow({ width: 1366, height: 860, minWidth: 1024, minHeight: 640, show: false, title: app.getName(), webPreferences: webPreferences() });
  main.once("ready-to-show", () => main?.show());
  main.maximize();
  main.on("closed", () => { main = null; });
}

/** Web Serial for the scale (useScale.ts) on the app's own pages only; nothing else is granted. */
function permissions() {
  const s = session.defaultSession;
  const allowed = new Set(["serial", "clipboard-sanitized-write", "fullscreen"]);
  s.setPermissionCheckHandler((_wc, permission, o) => allowed.has(permission) && isAppUrl(o));
  s.setPermissionRequestHandler((wc, permission, cb) => cb(allowed.has(permission) && isAppUrl(wc.getURL())));
  s.setDevicePermissionHandler((d) => d.deviceType === "serial" && isAppUrl(d.origin));
  s.on("select-serial-port", (e, ports, _wc, cb) => {
    e.preventDefault();
    if (ports.length <= 1) return cb(ports[0]?.portId ?? "");
    const labels = ports.map((p) => p.displayName || p.portName || p.portId);
    void dialog.showMessageBox({ type: "question", message: "Which port is the scale on?", buttons: [...labels, "Cancel"], cancelId: labels.length })
      .then(({ response }) => cb(ports[response]?.portId ?? ""));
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

function ipc() {
  // window.desktop.print(kind): silently to the chosen printer, or the system dialog when none is set for that kind
  ipcMain.handle("desktop:print", async (e, kind: "receipt" | "document") => {
    if (!isAppUrl(e.sender.getURL())) return { ok: false, error: "Not allowed" };
    const deviceName = kind === "receipt" ? config.receiptPrinter : config.documentPrinter;
    return new Promise<{ ok: boolean; error?: string }>((resolve) => {
      e.sender.print({ silent: !!deviceName, deviceName: deviceName ?? undefined, printBackground: true, margins: kind === "receipt" ? { marginType: "none" } : undefined },
        (ok, error) => resolve(ok ? { ok } : { ok, error: error || "Print cancelled" }));
    });
  });
  // offline activation: the PC code to send us (the activation screen only)
  ipcMain.handle("desktop:pc-code", async (e) => (isStaticPage(e.sender.getURL()) ? pcCode() : null));
  // the welcome screen's choice — only that page may ask
  ipcMain.handle("desktop:choose-mode", async (e, mode: "local" | "remote") => {
    if (!isStaticPage(e.sender.getURL()) || (mode !== "local" && mode !== "remote")) return false;
    config.mode = mode; saveConfig(config);
    void start();
    return true;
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
    if (r.ok) setTimeout(() => void (databaseUrl && origin ? main!.loadURL(origin) : start()), 800);
    return r.ok ? { ok: true, business: r.business, nodeCode: r.nodeCode } : r;
  });
}


async function startLocal() {
  secrets ??= loadSecrets();
  await main!.loadFile(STATIC("starting.html"), { query: { step: "Starting the database…" } });
  pgPort = await freePort();
  databaseUrl = await startPostgres(pgPort, secrets.dbPassword);
  void main!.loadFile(STATIC("starting.html"), { query: { step: "Updating the database…" } });
  // this PC's sync node is its licence series (S1, S2…; docs/18 §B3a); "L" until it has one (development)
  const node = noLicence() ? null : (await currentLicence(config.licencePublicKey))?.node ?? null;
  await bootDatabase(databaseUrl, node ?? "L");
  void main!.loadFile(STATIC("starting.html"), { query: { step: "Starting the app…" } });
  appPort = config.shareOnLan ? config.lanPort : await freePort();
  const licence = noLicence() ? undefined : { file: licenceFile(), publicKey: config.licencePublicKey, machine: await machineHash() };
  const url = await startServer({ databaseUrl, appSecret: secrets.appSecret, jobSecret: secrets.jobSecret, host: config.shareOnLan ? "0.0.0.0" : "127.0.0.1", port: appPort, licence, appUrl: config.appUrl });
  origin = new URL(url).origin;
  await startSync(url);
  // kitchen tickets of this PC's orders → its network printers (kitchen-orders.md §3)
  timers.push(runLocalPrinting(url, secrets.jobSecret));
  await main!.loadURL(url);
  // the light job runner (stock drift check …) — what the cloud's cron worker does online
  const cron = () => void fetch(`${url}/api/cron`, { method: "POST", headers: { Authorization: `Bearer ${secrets!.jobSecret}` } }).catch(() => {});
  timers.push(setInterval(cron, 5 * 60_000));
  // daily backup: at start when the last one is older than 20 h, then checked every 6 h
  const maybeBackup = () => {
    if (config.lastBackupAt && Date.now() - config.lastBackupAt < 20 * 3600_000) return;
    backupNow(config.backupDir ?? defaultBackupDir(), databaseUrl)
      .then(() => { config.lastBackupAt = Date.now(); saveConfig(config); void buildMenu(); })
      .catch((err) => console.error("backup failed", err));
  };
  timers.push(setTimeout(maybeBackup, 60_000));
  timers.push(setInterval(maybeBackup, 6 * 3600_000));
  // licence: renew now and every 6 hours whenever the website can be reached (the app server re-reads the file)
  if (!noLicence()) {
    const renewNow = () => void renewLicence(config.appUrl).catch(() => {});
    renewNow();
    timers.push(setInterval(renewNow, 6 * 3600_000));
  }
}

/**
 * Cloud sync (setups B and C, docs/18 §B3b) when the plan includes it: the app server does the work (/api/sync/run);
 * this shell holds the device token and says when. On the first start the business is downloaded before the app opens —
 * an empty PC must never offer to set up a new business of its own.
 */
type SyncRun = { ok: boolean; phase?: "download" | "synced"; pulled?: number; error?: string; busy?: boolean; live?: Live | null } | null;
async function startSync(url: string) {
  const lic = noLicence() ? null : await currentLicence(config.licencePublicKey);
  const token = lic?.setups?.some((x) => x === "hub_sync" || x === "per_pc") ? readToken() : null;
  if (!token) return;
  const once = (budgetMs?: number): Promise<SyncRun> => fetch(`${url}/api/sync/run`, {
    method: "POST", headers: { Authorization: `Bearer ${secrets!.jobSecret}`, "Content-Type": "application/json" },
    body: JSON.stringify({ appUrl: config.appUrl, token, budgetMs }),
  }).then((r) => r.json() as Promise<SyncRun>).catch(() => null);
  let got = 0;
  for (let r = await once(120_000); ; r = await once(120_000)) {
    got += r?.pulled ?? 0;
    if (r?.ok && r.phase === "download") { void main!.loadFile(STATIC("starting.html"), { query: { step: `Downloading your business… ${got.toLocaleString()} records` } }); continue; }
    if (r && !r.ok && r.phase === "download") {
      await main!.loadFile(STATIC("starting.html"), { query: { error: `Can't download your business yet: ${r.error ?? "no answer"}. Retrying in 30 seconds…` } });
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
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        again = false;
        const r = await once();
        lastRun = Date.now();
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
  void sync();
}
let stopListening: () => void = () => {};

async function start() {
  if (!main) createWindow();
  try {
    if (config.mode === "remote") { origin = new URL(config.appUrl).origin; await main!.loadURL(config.appUrl); }
    else if (config.mode === "local") {
      // a PC must be activated before it runs the business here (docs/19 §4)
      if (!noLicence()) {
        if (!config.licencePublicKey) throw new Error("This build has no licence key (app.json licencePublicKey) — it can't be activated");
        if (!(await currentLicence(config.licencePublicKey))) { await main!.loadFile(STATIC("activate.html"), { query: { site: new URL(config.appUrl).host } }); await buildMenu(); return; }
      }
      await startLocal();
    }
    else await main!.loadFile(STATIC("welcome.html"));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    void main?.loadFile(STATIC("starting.html"), { query: { error: msg } });
  }
  await buildMenu();
}

function stopTimers() { timers.forEach(clearInterval); timers.length = 0; stopListening(); }

async function shutdown() {
  stopTimers();
  await stopServer();
  await stopPostgres();
}

/** Restart the local database and server (after turning Wi-Fi sharing on / off). */
async function restartLocal() {
  await shutdown();
  await startLocal();
  await buildMenu();
}

/** Replace this PC's data with a backup: a fresh backup of the current data is taken first, so it can be undone. */
async function restoreFlow() {
  const pick = await dialog.showOpenDialog({ title: "Choose a backup", defaultPath: config.backupDir ?? defaultBackupDir(), filters: [{ name: "Billing backup", extensions: ["gz"] }], properties: ["openFile"] });
  const file = pick.filePaths[0];
  if (pick.canceled || !file) return;
  const ok = await dialog.showMessageBox({ type: "warning", buttons: ["Restore", "Cancel"], cancelId: 1, defaultId: 1, message: `Replace all data on this PC with ${path.basename(file)}?`, detail: "Everything entered after that backup is replaced. A backup of the current data is saved first." });
  if (ok.response !== 0) return;
  try {
    const safety = await backupNow(config.backupDir ?? defaultBackupDir(), databaseUrl);
    config.lastBackupAt = Date.now(); saveConfig(config);
    stopTimers(); // no scheduled backup or job may run while the tables are being replaced
    await stopServer();
    void main?.loadFile(STATIC("starting.html"), { query: { step: "Restoring the backup…" } });
    await restoreFrom(file, databaseUrl);
    await restartLocal();
    void dialog.showMessageBox({ type: "info", message: "Backup restored", detail: `The data before restoring was saved as ${path.basename(safety)}.` });
  } catch (err) {
    dialog.showErrorBox("Restore failed", err instanceof Error ? err.message : String(err));
    await restartLocal().catch(() => {});
  }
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
  const shop: MenuItemConstructorOptions[] = local ? [{ label: "This PC", submenu: [
    { label: "Share on shop Wi-Fi (hub)", type: "checkbox", checked: config.shareOnLan, click: async (item) => {
      config.shareOnLan = item.checked; saveConfig(config);
      try { await restartLocal(); } catch (err) { void dialog.showErrorBox("Could not restart", err instanceof Error ? err.message : String(err)); }
    } },
    // address + QR code for tablets, other PCs and the TV (Settings › Shop Wi-Fi)
    { label: "Address and QR code for other devices…", enabled: config.shareOnLan, click: () => { if (origin) void main?.loadURL(`${origin}/settings/shop-wifi`); } },
    { type: "separator" },
    { label: "Back up now", click: () => void backupNow(config.backupDir ?? defaultBackupDir(), databaseUrl)
      .then((f) => { config.lastBackupAt = Date.now(); saveConfig(config); void buildMenu(); void dialog.showMessageBox({ type: "info", message: "Backup saved", detail: f }); })
      .catch((err) => dialog.showErrorBox("Backup failed", err instanceof Error ? err.message : String(err))) },
    { label: "Choose backup folder…", click: async () => {
      const r = await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"], defaultPath: config.backupDir ?? defaultBackupDir() });
      if (!r.canceled && r.filePaths[0]) { config.backupDir = r.filePaths[0]; saveConfig(config); void buildMenu(); }
    } },
    { label: "Open backup folder", click: () => void shell.openPath(config.backupDir ?? defaultBackupDir()) },
    { label: "Restore from backup…", click: () => void restoreFlow() },
    { type: "separator" },
    { label: "Renew licence without internet…", click: () => void main?.loadFile(STATIC("activate.html"), { query: { site: new URL(config.appUrl).host, tab: "code" } }) },
    { label: config.lastBackupAt ? `Last backup: ${new Date(config.lastBackupAt).toLocaleString()}` : "No backup yet", enabled: false },
  ] }] : [];
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: "appMenu" } as MenuItemConstructorOptions] : []),
    { label: "File", submenu: [
      { label: "Home", accelerator: "CmdOrCtrl+Shift+H", click: () => { if (origin) void main?.loadURL(origin); } },
      { type: "separator" },
      { label: "Change setup (this PC / website)…", click: async () => {
        const r = await dialog.showMessageBox({ type: "question", buttons: ["Change", "Cancel"], cancelId: 1, message: "Choose again between running on this PC and opening the website?", detail: "Nothing is deleted: this PC's data stays and comes back when you choose \"This PC\" again." });
        if (r.response !== 0) return;
        config.mode = null; saveConfig(config); await shutdown(); origin = ""; await start();
      } },
      { type: "separator" }, mac ? { role: "close" } : { role: "quit" },
    ] },
    { role: "editMenu" },
    { label: "View", submenu: [{ role: "reload" }, { role: "forceReload" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }, ...(app.isPackaged ? [] : [{ role: "toggleDevTools" } as MenuItemConstructorOptions])] },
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
      { label: "Check for updates", enabled: app.isPackaged, click: () => void autoUpdater.checkForUpdatesAndNotify() },
    ] },
  ]));
}

// One copy at a time: a second launch brings the open window forward (two copies would fight over the database).
// development: DESKTOP_PROFILE=<name> runs with a separate data folder (its own database, licence and settings)
if (!app.isPackaged && process.env.DESKTOP_PROFILE && /^[a-z0-9-]{1,20}$/.test(process.env.DESKTOP_PROFILE)) {
  app.setPath("userData", path.join(app.getPath("appData"), `${app.getName()}-${process.env.DESKTOP_PROFILE}`));
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => { if (main) { if (main.isMinimized()) main.restore(); main.focus(); } });
  app.on("web-contents-created", (_e, wc) => lockDown(wc));
  app.whenReady().then(async () => {
    config = loadConfig();
    permissions();
    ipc();
    restartAgent();
    await start();
    if (app.isPackaged) autoUpdater.checkForUpdatesAndNotify().catch(() => { /* offline or no feed yet */ });
    app.on("activate", () => { if (!main) { createWindow(); if (origin) void main!.loadURL(origin); } });
  });
  // the database is shut down cleanly before the app exits
  app.on("before-quit", (e) => {
    if (quitting) return;
    e.preventDefault(); quitting = true;
    void shutdown().finally(() => app.exit(0));
  });
  app.on("window-all-closed", () => { if (process.platform !== "darwin" || config.mode === "local") app.quit(); });
}
