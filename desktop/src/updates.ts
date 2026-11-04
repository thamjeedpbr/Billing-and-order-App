import { app, dialog, shell, type BrowserWindow, type MessageBoxOptions } from "electron";
import { autoUpdater } from "electron-updater";

/**
 * Updates (docs/18 §Releasing): electron-updater reads the public releases repo's feed and downloads a new version in
 * the background. Checked at start and every 4 hours (a shop PC runs for days). When it is downloaded the PC asks once
 * per version: Restart now, or Later — then it installs when the app is closed. Where the download can't go through
 * (an unsigned Mac can't update itself), it offers the download page instead.
 */
export type UpdateState =
  | { state: "idle" | "checking" | "latest" }
  | { state: "downloading"; version: string; percent: number }
  | { state: "ready"; version: string }
  | { state: "error"; version: string | null; error: string };

const EVERY_MS = 4 * 3600_000;
let state: UpdateState = { state: "idle" };
let offered = "";        // the version already offered (restart or download page), so it asks once
let manual = false;      // Help › Check for updates: say the outcome even when there is nothing new
let o: { window: () => BrowserWindow | null; changed: () => void; restart: () => void; downloadPage: string } | null = null;

export const updateState = () => state;

function set(s: UpdateState) { state = s; o?.changed(); }

async function ask(opts: MessageBoxOptions) {
  const w = o?.window();
  return (w ? dialog.showMessageBox(w, opts) : dialog.showMessageBox(opts)).then((r) => r.response);
}

async function offerRestart(version: string) {
  offered = version;
  const r = await ask({ type: "info", title: "Update ready", message: `Version ${version} is ready to install`,
    detail: "Restart now to install it — about a minute; nothing entered is lost. Counters and tablets using this PC wait until it is back.\n\nOr carry on: it installs by itself the next time the app is closed.",
    buttons: ["Restart now", "Later"], defaultId: 1, cancelId: 1, noLink: true });
  if (r === 0) o?.restart();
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

/** Help › Check for updates. */
export function checkNow() {
  if (state.state === "ready") return void offerRestart(state.version);
  if (state.state === "downloading") return void ask({ type: "info", title: "Updating", message: `Version ${state.version} is downloading (${state.percent}%)`, detail: "The app asks to restart when it is ready.", buttons: ["OK"] });
  manual = true;
  check();
}

export function startUpdates(opts: NonNullable<typeof o>) {
  o = opts;
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("checking-for-update", () => set({ state: "checking" }));
  autoUpdater.on("update-available", (i) => set({ state: "downloading", version: i.version, percent: 0 }));
  autoUpdater.on("download-progress", (p) => { if (state.state === "downloading") state = { ...state, percent: Math.round(p.percent) }; });
  autoUpdater.on("update-not-available", () => {
    set({ state: "latest" });
    if (manual) void ask({ type: "info", title: "No update", message: `You have the newest version (${app.getVersion()})`, buttons: ["OK"] });
    manual = false;
  });
  autoUpdater.on("update-downloaded", (i) => {
    set({ state: "ready", version: i.version });
    manual = false;
    if (offered !== i.version) void offerRestart(i.version);
  });
  autoUpdater.on("error", (e) => {
    const version = state.state === "downloading" ? state.version : null;
    set({ state: "error", version, error: e?.message ?? String(e) });
    // a new version exists but this PC can't fetch / install it (unsigned Mac, blocked download): the download page
    if (version && (manual || offered !== version)) void offerDownload(version);
    else if (manual) void ask({ type: "warning", title: "Couldn't check for updates", message: "Couldn't reach the update server", detail: "Check the internet connection and try again.", buttons: ["OK"] });
    manual = false;
  });
  check();
  setInterval(check, EVERY_MS);
}
