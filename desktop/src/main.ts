import { app, BrowserWindow, Menu, dialog, ipcMain, session, shell, type MenuItemConstructorOptions, type WebContents } from "electron";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { autoUpdater } from "electron-updater";
import { loadConfig, saveConfig, type DesktopConfig } from "./config";

/**
 * Desktop shell, phase B1 (docs/18-desktop-offline.md): the hosted app in a window of its own, with silent receipt
 * printing, the weighing scale over Web Serial, an offline screen and auto-update. It carries no database or server
 * keys — the app it opens does all of that. Phase B2 replaces the remote URL with a local server and database.
 */

let config: DesktopConfig;
let main: BrowserWindow | null = null;
const appOrigin = () => new URL(config.appUrl).origin;
const isAppUrl = (url: string) => { try { return new URL(url).origin === appOrigin(); } catch { return false; } };
const OFFLINE = path.join(__dirname, "..", "static", "offline.html");
const isOfflinePage = (url: string) => url.split("?")[0] === pathToFileURL(OFFLINE).href;

/** Same preload and sandbox for the main window and the print windows the app opens. */
const webPreferences = () => ({ preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false });

function lockDown(wc: WebContents) {
  // links to anywhere else open in the user's browser; the window itself never leaves the app
  wc.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url)) return { action: "allow", overrideBrowserWindowOptions: { width: 900, height: 1000, autoHideMenuBar: true, webPreferences: webPreferences() } };
    if (/^https?:|^mailto:|^tel:|^whatsapp:/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  wc.on("will-navigate", (e, url) => {
    if (isAppUrl(url) || isOfflinePage(url)) return;
    e.preventDefault();
    if (/^https?:/.test(url)) void shell.openExternal(url);
  });
  // no connection: the offline screen, which comes back by itself once the server answers again
  wc.on("did-fail-load", (_e, code, _desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 /* aborted (a navigation replaced this one) */ || !isAppUrl(url)) return;
    void wc.loadFile(OFFLINE, { query: { url } });
  });
}

function createWindow() {
  main = new BrowserWindow({ width: 1366, height: 860, minWidth: 1024, minHeight: 640, show: false, title: app.getName(), webPreferences: webPreferences() });
  main.once("ready-to-show", () => main?.show());
  main.maximize();
  main.on("closed", () => { main = null; });
  void main.loadURL(config.appUrl);
}

/** Web Serial for the scale (src/components/kds/useScale.ts) on the app's own pages only; nothing else is granted. */
function permissions() {
  const s = session.defaultSession;
  const allowed = new Set(["serial", "clipboard-sanitized-write", "fullscreen"]);
  s.setPermissionCheckHandler((_wc, permission, origin) => allowed.has(permission) && isAppUrl(origin));
  s.setPermissionRequestHandler((wc, permission, cb) => cb(allowed.has(permission) && isAppUrl(wc.getURL())));
  s.setDevicePermissionHandler((d) => d.deviceType === "serial" && isAppUrl(d.origin));
  // requestPort() shows no chooser in Electron: take the only port, or ask which one when there are several
  s.on("select-serial-port", (e, ports, _wc, cb) => {
    e.preventDefault();
    if (ports.length <= 1) return cb(ports[0]?.portId ?? "");
    const labels = ports.map((p) => p.displayName || p.portName || p.portId);
    void dialog.showMessageBox({ type: "question", message: "Which port is the scale on?", buttons: [...labels, "Cancel"], cancelId: labels.length })
      .then(({ response }) => cb(ports[response]?.portId ?? ""));
  });
}

/** window.desktop.print(kind): silently to the chosen printer, or the system dialog when none is set for that kind. */
function printing() {
  ipcMain.handle("desktop:print", async (e, kind: "receipt" | "document") => {
    if (!isAppUrl(e.sender.getURL())) return { ok: false, error: "Not allowed" };
    const deviceName = kind === "receipt" ? config.receiptPrinter : config.documentPrinter;
    return new Promise<{ ok: boolean; error?: string }>((resolve) => {
      e.sender.print({ silent: !!deviceName, deviceName: deviceName ?? undefined, printBackground: true, margins: kind === "receipt" ? { marginType: "none" } : undefined },
        (ok, error) => resolve(ok ? { ok } : { ok, error: error || "Print cancelled" }));
    });
  });
}

async function buildMenu() {
  const printers = main ? await main.webContents.getPrintersAsync() : [];
  const pick = (key: "receiptPrinter" | "documentPrinter"): MenuItemConstructorOptions[] => [
    { label: "Ask every time", type: "radio", checked: !config[key], click: () => { config[key] = null; saveConfig(config); } },
    { type: "separator" },
    ...printers.map((p): MenuItemConstructorOptions => ({ label: p.displayName || p.name, type: "radio", checked: config[key] === p.name, click: () => { config[key] = p.name; saveConfig(config); } })),
  ];
  const mac = process.platform === "darwin";
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: "appMenu" } as MenuItemConstructorOptions] : []),
    { label: "File", submenu: [{ label: "Home", accelerator: "CmdOrCtrl+Shift+H", click: () => main?.loadURL(config.appUrl) }, { type: "separator" }, mac ? { role: "close" } : { role: "quit" }] },
    { role: "editMenu" },
    { label: "View", submenu: [{ role: "reload" }, { role: "forceReload" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }, ...(app.isPackaged ? [] : [{ role: "toggleDevTools" } as MenuItemConstructorOptions])] },
    { label: "Printers", submenu: [
      { label: "Receipt printer (80 mm)", submenu: pick("receiptPrinter") },
      { label: "Invoice / report printer (A4)", submenu: pick("documentPrinter") },
      { type: "separator" },
      { label: "Refresh printer list", click: () => void buildMenu() },
    ] },
    { role: "windowMenu" },
    { role: "help", submenu: [{ label: `Version ${app.getVersion()}`, enabled: false }, { label: "Check for updates", enabled: app.isPackaged, click: () => void autoUpdater.checkForUpdatesAndNotify() }] },
  ]));
}

// One copy at a time: a second launch brings the open window forward.
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => { if (main) { if (main.isMinimized()) main.restore(); main.focus(); } });
  app.on("web-contents-created", (_e, wc) => lockDown(wc));
  app.whenReady().then(async () => {
    config = loadConfig();
    permissions();
    printing();
    createWindow();
    await buildMenu();
    // published builds update themselves from DESKTOP_UPDATE_URL (electron-builder.yml); development copies don't
    if (app.isPackaged) autoUpdater.checkForUpdatesAndNotify().catch(() => { /* offline or no feed yet */ });
    app.on("activate", () => { if (!main) createWindow(); });
  });
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
}
