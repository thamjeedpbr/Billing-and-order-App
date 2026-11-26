import { BrowserWindow, WebContentsView, session, shell, type Session } from "electron";

/**
 * The AI panel (docs/26 › AI button): the real ChatGPT / Claude / … website beside the app's page. ChatGPT, Claude and
 * Gemini refuse to be shown inside another site's <iframe>, so the page (src/components/shell/AiAssistant.tsx) draws
 * the panel's bar and an empty box and tells us where the box is; we lay a browser view of our own exactly over it.
 *
 * - One view per chat site, all in one saved session ("persist:ai-chat"): the user signs in once and stays signed in;
 *   the app's own session (and its cookies) is never shared with the chat sites.
 * - The view has no preload and no `window.desktop`; it is sandboxed like any website.
 * - Only the chat sites and their sign-in pages open inside it; any other link opens in the user's browser.
 */

/** Must match WEB_CHATS in src/lib/mcp/oauth-rules.ts: the only pages the page may ask us to open. */
const START: Record<string, string> = {
  chatgpt: "https://chatgpt.com/",
  claude: "https://claude.ai/new",
  gemini: "https://gemini.google.com/app",
  perplexity: "https://www.perplexity.ai/",
  mistral: "https://chat.mistral.ai/chat",
};
/** Sites that may load in the panel or in its sign-in pop-ups: the chat sites, and the sign-in pages they send you to. */
const INSIDE = [
  "chatgpt.com", "openai.com", "oaistatic.com", "oaiusercontent.com", "claude.ai", "claude.com", "anthropic.com",
  "gemini.google.com", "google.com", "gstatic.com", "googleusercontent.com", "perplexity.ai", "mistral.ai",
  "apple.com", "microsoftonline.com", "live.com", "microsoft.com", "auth0.com", "clerk.com", "workos.com",
];
const under = (host: string, d: string) => host === d || host.endsWith("." + d);
const inside = (url: string) => {
  try { const u = new URL(url); return u.protocol === "https:" && INSIDE.some((d) => under(u.hostname, d)); } catch { return false; }
};
export const isChatStart = (key: unknown, url: unknown) => typeof key === "string" && typeof url === "string" && START[key] === url;

export type Rect = { x: number; y: number; width: number; height: number };
export type AiOp = { op: "show"; key: string; url: string; bounds: Rect | null; reset?: boolean } | { op: "hide" } | { op: "external"; url: string };

const views = new Map<string, WebContentsView>();
let bounds: Rect | null = null;
let shownKey: string | null = null;
let chatSession: Session | null = null;

/** The panel's session: a browser like Chrome to the chat sites (Google's sign-in refuses anything that looks embedded). */
function chats(): Session {
  if (chatSession) return chatSession;
  const s = session.fromPartition("persist:ai-chat");
  const os = process.platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : process.platform === "win32" ? "Windows NT 10.0; Win64; x64" : "X11; Linux x86_64";
  s.setUserAgent(`Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`);
  // copy buttons work; the microphone, camera, location, notifications… are not granted to the chat sites
  const allowed = new Set(["clipboard-sanitized-write", "fullscreen"]);
  s.setPermissionCheckHandler((_wc, permission, origin) => allowed.has(permission) && inside(origin));
  s.setPermissionRequestHandler((wc, permission, cb) => cb(allowed.has(permission) && inside(wc.getURL())));
  return (chatSession = s);
}

function guard(wc: Electron.WebContents, win: BrowserWindow) {
  // sign-in pop-ups (Google, Apple, Microsoft) stay in the panel's session; anything else opens in the user's browser
  wc.setWindowOpenHandler(({ url }) => {
    if (inside(url)) {
      return { action: "allow", overrideBrowserWindowOptions: { parent: win, width: 520, height: 720, autoHideMenuBar: true, title: "Sign in",
        webPreferences: { session: chats(), sandbox: true, contextIsolation: true, nodeIntegration: false } } };
    }
    if (/^https?:|^mailto:/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  wc.on("did-create-window", (child) => guard(child.webContents, win));
  wc.on("will-navigate", (e, url) => {
    if (inside(url)) return;
    e.preventDefault();
    if (/^https?:/.test(url)) void shell.openExternal(url);
  });
  wc.on("will-redirect", (e, url) => { if (!inside(url)) e.preventDefault(); });
}

function view(win: BrowserWindow, key: string, url: string): WebContentsView {
  let v = views.get(key);
  if (v && !v.webContents.isDestroyed()) return v;
  v = new WebContentsView({ webPreferences: { session: chats(), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true } });
  v.setBackgroundColor("#ffffff");
  guard(v.webContents, win);
  views.set(key, v);
  void v.webContents.loadURL(url);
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

export function aiPanel(win: BrowserWindow, op: AiOp): boolean {
  if (op.op === "hide") { hideAll(); return true; }
  if (op.op === "external") {
    if (!Object.values(START).includes(op.url)) return false;
    void shell.openExternal(op.url);
    return true;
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
