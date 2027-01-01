import { app, BrowserWindow, WebContentsView, clipboard, screen, session, shell, systemPreferences, type Session } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { appWindowArgs, canAppWindow, chatLink, googleBlockedPage, inside, isGoogleRejected, isHttps, isOAuthStart, loadFailedPage, safeUrl } from "./ai-hosts";

/**
 * The AI panel (docs/26 › AI button): the real ChatGPT / Claude / … website beside the app's page. ChatGPT, Claude and
 * Gemini refuse to be shown inside another site's <iframe>, so the page (src/components/shell/AiAssistant.tsx) draws
 * the panel's bar and an empty box and tells us where the box is; we lay a browser view of our own exactly over it.
 *
 * - One view per chat site, all in one saved session ("persist:ai-chat"): the user signs in once and stays signed in;
 *   the app's own session (and its cookies) is never shared with the chat sites.
 * - The view has no preload and no `window.desktop`; it is sandboxed like any website.
 * - Only the chat sites and their sign-in pages open inside it; any other link opens in the user's browser. A sign-in
 *   pop-up, and a server redirect, may go to any https page: sending a sign-in hop to the user's browser signs them in
 *   there and never back here (ai-hosts.ts).
 */

/** Must match WEB_CHATS in src/lib/mcp/oauth-rules.ts: the only pages the page may ask us to open. */
const START: Record<string, string> = {
  chatgpt: "https://chatgpt.com/",
  claude: "https://claude.ai/new",
  gemini: "https://gemini.google.com/app",
  perplexity: "https://www.perplexity.ai/",
  mistral: "https://chat.mistral.ai/chat",
};
/**
 * logs/ai-panel.log (Help › Open logs folder): what the panel opened, sent to the browser, failed to load — so a
 * blank panel on a shop's PC can be explained. Addresses without query or #fragment (no tokens); kept under 1 MB.
 */
function plog(...parts: string[]) {
  try {
    const dir = path.join(app.getPath("userData"), "logs");
    const file = path.join(dir, "ai-panel.log");
    fs.mkdirSync(dir, { recursive: true });
    if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > 1_000_000) fs.renameSync(file, file + ".old");
    fs.appendFileSync(file, `${new Date().toISOString()} ${parts.join(" ")}\n`);
  } catch { /* never let logging break the panel */ }
}

export const isChatStart = (key: unknown, url: unknown) => typeof key === "string" && typeof url === "string" && START[key] === url;

export type Rect = { x: number; y: number; width: number; height: number };
export type AiOp = { op: "show"; key: string; url: string; bounds: Rect | null; reset?: boolean } | { op: "hide" } | { op: "external"; url: string }
  | { op: "paste"; key: string; url: string };
export type PasteResult = { ok: true } | { ok: false; error: "no-link" | "not-shown" };

const views = new Map<string, WebContentsView>();
let bounds: Rect | null = null;
let shownKey: string | null = null;
let chatSession: Session | null = null;
/** The app's own website host(s), kept in the panel too (ai-hosts.ts › inside). */
let site: string[] = [];
export function setWebsite(appUrl: string) { try { site = [new URL(appUrl).hostname]; } catch { site = []; } }
/** Stays in the panel: a chat site, a sign-in page, the app's website, or the start of an OAuth sign-in. */
const keep = (url: string) => inside(url, site) || isOAuthStart(url);

/** The panel's session: a browser like Chrome to the chat sites (Google's sign-in refuses anything that looks embedded). */
function chats(): Session {
  if (chatSession) return chatSession;
  const s = session.fromPartition("persist:ai-chat");
  const os = process.platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : process.platform === "win32" ? "Windows NT 10.0; Win64; x64" : "X11; Linux x86_64";
  s.setUserAgent(`Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`);
  // copy buttons and the microphone (voice chat) work; the camera, location, notifications… are not granted.
  // Windows also needs Settings › Privacy › Microphone › "Let desktop apps access your microphone"; macOS asks once.
  const allowed = new Set(["clipboard-sanitized-write", "fullscreen"]);
  s.setPermissionCheckHandler((_wc, permission, origin, details) => {
    if (permission === "media") return details.mediaType === "audio" && inside(origin);
    return allowed.has(permission) && inside(origin);
  });
  s.setPermissionRequestHandler((wc, permission, cb, details) => {
    const url = "requestingUrl" in details && details.requestingUrl ? details.requestingUrl : wc.getURL();
    if (permission === "media") {
      const types = "mediaTypes" in details ? details.mediaTypes ?? [] : [];
      if (!(types.length > 0 && types.every((t) => t === "audio") && inside(url))) return cb(false);
      if (process.platform !== "darwin") return cb(true);
      void systemPreferences.askForMediaAccess("microphone").then(cb, () => cb(false));
      return;
    }
    cb(allowed.has(permission) && inside(url));
  });
  return (chatSession = s);
}

function guard(wc: Electron.WebContents, win: BrowserWindow, key: string, popup = false) {
  // Google refused its sign-in (an embedded browser): show the panel's own page on what to do instead
  const rejected = (url: string) => {
    if (!isGoogleRejected(url)) return;
    const v = views.get(key);
    if (popup) wc.close();
    if (v && !v.webContents.isDestroyed()) void v.webContents.loadURL(googleBlockedPage(key, START[key] ?? "about:blank"));
  };
  // Google opens its refusal either as a new page or in-page (its sign-in is a single-page app)
  wc.on("did-navigate", (_e, url) => rejected(url));
  wc.on("did-navigate-in-page", (_e, url, isMainFrame) => { if (isMainFrame) rejected(url); });
  // sign-in pop-ups (Google, Apple, Microsoft) stay in the panel's session; anything else opens in the user's browser
  wc.setWindowOpenHandler(({ url }) => {
    if (keep(url) || (popup && isHttps(url)) || url === "about:blank") {
      return { action: "allow", overrideBrowserWindowOptions: { parent: win, width: 520, height: 720, autoHideMenuBar: true, title: "Sign in",
        webPreferences: { session: chats(), sandbox: true, contextIsolation: true, nodeIntegration: false } } };
    }
    plog(key, "pop-up to browser", safeUrl(url));
    if (/^https?:|^mailto:/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  // a pop-up is a sign-in window: it may visit whatever its sign-in needs (same walled-off session, no preload)
  wc.on("did-create-window", (child) => guard(child.webContents, win, key, true));
  wc.on("will-navigate", (e, url) => {
    if (keep(url) || (popup && isHttps(url))) return;
    e.preventDefault();
    plog(key, "link to browser", safeUrl(url));
    if (/^https?:/.test(url)) void shell.openExternal(url);
  });
  // the server sends these, not the user: a hop of a sign-in we let start
  wc.on("will-redirect", (e, url) => { if (!isHttps(url)) { e.preventDefault(); plog(key, "redirect stopped", safeUrl(url)); } });
  wc.on("did-navigate", (_e, url, code) => plog(key, popup ? "pop-up" : "page", String(code), safeUrl(url)));
}

function view(win: BrowserWindow, key: string, url: string): WebContentsView {
  let v = views.get(key);
  if (v && !v.webContents.isDestroyed()) return v;
  v = new WebContentsView({ webPreferences: { session: chats(), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true } });
  v.setBackgroundColor("#ffffff");
  views.set(key, v);
  guard(v.webContents, win, key);
  const wc = v.webContents;
  // a failed load or a crashed page: our page with Reload, not a white box (-3 = a load replaced by another)
  wc.on("did-fail-load", (_e, code, desc, failed, isMainFrame) => {
    if (!isMainFrame || code === -3 || failed.startsWith("data:")) return;
    plog(key, "load failed", String(code), desc, safeUrl(failed));
    void wc.loadURL(loadFailedPage(key, url, `${desc} (${code})`));
  });
  wc.on("render-process-gone", (_e, d) => {
    plog(key, "page stopped", d.reason, String(d.exitCode));
    if (d.reason !== "clean-exit") void wc.loadURL(loadFailedPage(key, url, `the page stopped (${d.reason})`));
  });
  wc.on("unresponsive", () => plog(key, "page not responding", safeUrl(wc.getURL())));
  wc.on("console-message", (e) => { if (e.level === "error") plog(key, "page error", String(e.message).replace(/https?:\/\/\S+/g, (u) => safeUrl(u)).slice(0, 300)); });
  plog(key, "open", safeUrl(url));
  void wc.loadURL(url);
  return v;
}

/** Page pixels → window pixels (the page may be zoomed with Ctrl +/−). */
function place(win: BrowserWindow, v: WebContentsView, r: Rect) {
  const z = win.webContents.getZoomFactor();
  v.setBounds({ x: Math.round(r.x * z), y: Math.round(r.y * z), width: Math.max(0, Math.round(r.width * z)), height: Math.max(0, Math.round(r.height * z)) });
}

export function hideAll() {
  shownKey = null;
  for (const v of views.values()) if (!v.webContents.isDestroyed()) v.setVisible(false);
}

/**
 * "Paste sign-in link": the link the user copied from the chat site's email opens in that chat's panel, so the
 * sign-in lands here and not in the browser their mail program would open. Read from the clipboard here, on the
 * click, and only a link on that chat's own domains is used; nothing of the clipboard goes back to the page.
 */
export async function pasteLink(win: BrowserWindow, op: { key: string; url: string }): Promise<PasteResult> {
  if (!isChatStart(op.key, op.url)) return { ok: false, error: "not-shown" };
  const link = chatLink(op.key, await clipboard.readText());
  if (!link) return { ok: false, error: "no-link" };
  const v = view(win, op.key, op.url);
  plog(op.key, "sign-in link pasted", safeUrl(link));
  void v.webContents.loadURL(link);
  return { ok: true };
}

/**
 * "Open in browser": the chat as a bare window (no tabs) on the right half of the screen in the user's own default
 * browser when it is Chrome, Edge, Brave… — like the website's AI button does — so they stay signed in there. Any other
 * default browser (Firefox, Safari) just opens the page.
 */
async function openInBrowser(url: string, win: BrowserWindow): Promise<boolean> {
  try {
    const info = await app.getApplicationInfoForProtocol("https://");
    if (info.path && canAppWindow(info.name || info.path)) {
      const args = appWindowArgs(url, screen.getDisplayMatching(win.getBounds()).workArea);
      const child = process.platform === "darwin"
        ? spawn("open", ["-na", info.path, "--args", ...args], { stdio: "ignore", detached: true })
        : spawn(info.path, args, { stdio: "ignore", detached: true, windowsHide: true });
      child.on("error", (e) => { plog("browser window failed", e.message); void shell.openExternal(url); });
      child.unref();
      plog("opened in", info.name || info.path, safeUrl(url));
      return true;
    }
  } catch (e) { plog("default browser unknown", (e as Error).message); }
  void shell.openExternal(url);
  return true;
}

export function aiPanel(win: BrowserWindow, op: AiOp): boolean | Promise<PasteResult | boolean> {
  if (op.op === "hide") { hideAll(); return true; }
  if (op.op === "paste") return pasteLink(win, op);
  if (op.op === "external") {
    if (!Object.values(START).includes(op.url)) return false;
    return openInBrowser(op.url, win);
  }
  if (!isChatStart(op.key, op.url)) return false;
  if (op.bounds) bounds = op.bounds;
  if (!bounds) return false;
  const v = view(win, op.key, op.url);
  if (op.reset) void v.webContents.loadURL(op.url);
  for (const [k, other] of views) if (k !== op.key && !other.webContents.isDestroyed()) other.setVisible(false);
  // adding it again puts it on top of everything in the window
  if (shownKey !== op.key) win.contentView.addChildView(v);
  shownKey = op.key;
  place(win, v, bounds);
  v.setVisible(true);
  return true;
}

/** The main window: the panel steps aside while the page changes, and its views close with the window. */
export function watchWindow(win: BrowserWindow) {
  win.webContents.on("did-start-navigation", (d) => { if (d.isMainFrame && !d.isSameDocument) hideAll(); });
  win.webContents.on("render-process-gone", () => hideAll());
  win.on("closed", () => {
    for (const v of views.values()) if (!v.webContents.isDestroyed()) v.webContents.close();
    views.clear(); shownKey = null; bounds = null;
  });
}
