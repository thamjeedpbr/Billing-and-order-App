import { app, BrowserWindow, dialog, ipcMain, powerMonitor, screen, shell, type MessageBoxOptions, type WebPreferences } from "electron";
import { autoUpdater } from "electron-updater";

/**
 * Updates (docs/18 §Releasing): electron-updater reads the public releases repo's feed and downloads a new version in
 * the background. Checked at start and every 4 hours (a shop PC runs for days).
 * - While it downloads, a small window in the screen's corner (static/update.html) shows the percentage — and the
 *   taskbar button and Help menu do too; Hide puts the window away for this download.
 * - When it is downloaded the window asks: Restart now, or Later (then it installs when the app is closed). A PC nobody
 *   has touched for 30 minutes installs by itself after a 60-second countdown that Later or using the PC stops.
 * - Restart: the main window says "Installing…" while the database stops, then the installer shows its own progress
 *   and opens the app again by itself (build/installer.nsh). Never silent: a PC that showed nothing for a minute got
 *   the app opened again mid-install, from half-replaced files.
 * Where the download can't go through (an unsigned Mac can't update itself), it offers the download page instead.
 */
export type UpdateState =
  | { state: "idle" | "checking" | "latest" }
  | { state: "downloading"; version: string; percent: number }
  | { state: "ready"; version: string }
  | { state: "error"; version: string | null; error: string };

const EVERY_MS = 4 * 3600_000;
const IDLE_S = 30 * 60;          // a PC unused this long installs a ready update by itself…
const COUNTDOWN_MS = 60_000;     // …after this countdown in the update window
const POSTPONE_MS = 2 * 3600_000; // Later: not again by itself for this long
let state: UpdateState = { state: "idle" };
let offered = "";        // the version already offered the download page, so it asks once
let manual = false;      // Help › Check for updates: say the outcome even when there is nothing new
let hidden = "";         // the version whose download window was put away with Hide
let autoAt: number | null = null; // the idle countdown's end, while it runs
let postponedUntil = 0;
let menuPercent = -1;
let win: BrowserWindow | null = null;
let o: {
  window: () => BrowserWindow | null; changed: () => void; restart: () => void; downloadPage: string;
  /** static/update.html */ page: string; webPreferences: () => WebPreferences;
} | null = null;

export const updateState = () => state;
const view = () => ({ ...state, autoAt: state.state === "ready" ? autoAt : null });

function push() {
  if (win && !win.isDestroyed()) win.webContents.send("desktop:update-state", view());
  const main = o?.window();
  if (main && !main.isDestroyed()) main.setProgressBar(state.state === "downloading" ? Math.max(0.01, state.percent / 100) : -1);
}

function set(s: UpdateState) { state = s; if (s.state !== "ready") autoAt = null; push(); o?.changed(); }

/** The small update window, bottom-right of the main screen; `focus` brings it forward, otherwise it doesn't take the keyboard. */
function openWindow(focus: boolean) {
  if (!o) return;
  if (win && !win.isDestroyed()) { if (focus) { win.show(); win.focus(); } else win.showInactive(); push(); return; }
  const area = screen.getPrimaryDisplay().workArea;
  const W = 400, H = 170;
  win = new BrowserWindow({ width: W, height: H, x: area.x + area.width - W - 16, y: area.y + area.height - H - 16,
    resizable: false, maximizable: false, fullscreenable: false, alwaysOnTop: true, show: false, title: "App update",
    autoHideMenuBar: true, webPreferences: o.webPreferences() });
  win.setMenu(null);
  win.on("closed", () => { win = null; });
  win.once("ready-to-show", () => { if (focus) win?.show(); else win?.showInactive(); });
  void win.loadFile(o.page);
}

export function closeUpdateWindow() { if (win && !win.isDestroyed()) win.close(); }

async function ask(opts: MessageBoxOptions) {
  const w = o?.window();
  return (w ? dialog.showMessageBox(w, opts) : dialog.showMessageBox(opts)).then((r) => r.response);
}

async function offerDownload(version: string) {
  offered = version;
  const r = await ask({ type: "info", title: "Update available", message: `Version ${version} is out`,
    detail: `This PC has ${app.getVersion()} and can't install the new one by itself. Download it from the download page and install it over this one — the data on this PC stays.`,
    buttons: ["Open download page", "Later"], defaultId: 1, cancelId: 1, noLink: true });
  if (r === 0) void shell.openExternal(o!.downloadPage);
}

function check() {
  if (state.state === "downloading" || state.state === "ready") return;
  autoUpdater.checkForUpdates().catch(() => { /* reported by the "error" event */ });
}

/** Help › Check for updates (and Help › Restart to install). */
export function checkNow() {
  if (state.state === "ready" || state.state === "downloading") return openWindow(true);
  manual = true;
  check();
}

/** A ready update on a PC nobody is using: count down in the window, then install. Using the PC or Later stops it. */
function watchIdle() {
  if (state.state !== "ready") return;
  const idle = powerMonitor.getSystemIdleTime();
  if (autoAt) {
    if (idle < 5) { autoAt = null; postponedUntil = Date.now() + POSTPONE_MS; push(); }
    else if (Date.now() >= autoAt) { autoAt = null; o?.restart(); }
    return;
  }
  if (Date.now() < postponedUntil || idle < IDLE_S) return;
  autoAt = Date.now() + COUNTDOWN_MS;
  openWindow(false);
  push();
}

export function startUpdates(opts: NonNullable<typeof o>) {
  o = opts;
  ipcMain.handle("desktop:update", (e, what: unknown) => {
    if (!win || win.isDestroyed() || e.sender !== win.webContents) return null;
    if (what === "get") return view();
    if (what === "hide") { if (state.state === "downloading") hidden = state.version; closeUpdateWindow(); }
    else if (what === "later") { autoAt = null; postponedUntil = Date.now() + POSTPONE_MS; closeUpdateWindow(); }
    else if (what === "restart" && state.state === "ready") o?.restart();
    return true;
  });
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("checking-for-update", () => set({ state: "checking" }));
  autoUpdater.on("update-available", (i) => {
    set({ state: "downloading", version: i.version, percent: 0 });
    if (hidden !== i.version) openWindow(manual);
  });
  autoUpdater.on("download-progress", (p) => {
    if (state.state !== "downloading") return;
    state = { ...state, percent: Math.min(100, Math.round(p.percent)) };
    push();
    // the Help menu's label, in 10 % steps (rebuilding the menu on every chunk would be wasteful)
    const step = Math.floor(state.percent / 10);
    if (step !== menuPercent) { menuPercent = step; o?.changed(); }
  });
  autoUpdater.on("update-not-available", () => {
    set({ state: "latest" });
    if (manual) void ask({ type: "info", title: "No update", message: `You have the newest version (${app.getVersion()})`, buttons: ["OK"] });
    manual = false;
  });
  autoUpdater.on("update-downloaded", (i) => {
    set({ state: "ready", version: i.version });
    manual = false;
    menuPercent = -1;
    openWindow(false);
    o?.window()?.flashFrame(true);
  });
  autoUpdater.on("error", (e) => {
    const version = state.state === "downloading" ? state.version : null;
    set({ state: "error", version, error: e?.message ?? String(e) });
    closeUpdateWindow();
    // a new version exists but this PC can't fetch / install it (unsigned Mac, blocked download): the download page
    if (version && (manual || offered !== version)) void offerDownload(version);
    else if (manual) void ask({ type: "warning", title: "Couldn't check for updates", message: "Couldn't reach the update server", detail: "Check the internet connection and try again.", buttons: ["OK"] });
    manual = false;
  });
  check();
  setInterval(check, EVERY_MS);
  setInterval(watchIdle, 5_000);
}
