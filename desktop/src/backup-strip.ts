import { WebContentsView, type BrowserWindow } from "electron";
import path from "node:path";

/**
 * The backup strip (docs/38, docs/39 §5): a small bar the desktop shell lays over the bottom-left corner of the window
 * while a backup runs in the background — "Backing up Al Noor Grocery… 42%", then "done" (it goes by itself) or
 * "failed — why" (it stays until ×). Over every page the window shows: the app's own pages are a website loaded by URL
 * the shell can't edit, so it is a view of its own (static/backup-strip.html: no preload, no Node, sandboxed).
 * Its × only changes the page's title ("dismiss"), which is all the shell listens to.
 */
export type Strip = { text: string; pct: number | null; tone: "running" | "done" | "failed" };

const W = 380, H = 46, M = 12;
let view: WebContentsView | null = null;
let win: BrowserWindow | null = null;
let ready: Promise<unknown> | null = null;
let dismissed: () => void = () => {};

function place() {
  if (!win || !view || win.isDestroyed()) return;
  const b = win.getContentBounds();
  view.setBounds({ x: M, y: Math.max(0, b.height - H - M), width: Math.min(W, Math.max(0, b.width - 2 * M)), height: H });
}

function ensure(w: BrowserWindow) {
  if (view && win === w && !w.isDestroyed()) return view;
  drop();
  win = w;
  view = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false } });
  view.setBackgroundColor("#00000000");
  view.webContents.on("page-title-updated", (_e, title) => { if (title === "dismiss") dismissed(); });
  ready = view.webContents.loadFile(path.join(__dirname, "..", "static", "backup-strip.html")).catch(() => {});
  w.on("resize", place);
  w.once("closed", () => { if (win === w) { view = null; win = null; ready = null; } });
  return view;
}

/** Show (or update) the strip on the window, on top of every other view (the AI panel); null hides it. */
export function showStrip(w: BrowserWindow | null, s: Strip | null, onDismiss: () => void = () => {}) {
  dismissed = onDismiss;
  if (!s) { if (view && win && !win.isDestroyed()) { win.contentView.removeChildView(view); } return; }
  if (!w || w.isDestroyed()) return;
  const v = ensure(w);
  w.contentView.addChildView(v); // added again = moved to the top
  place();
  const js = `window.show?.(${JSON.stringify(s)})`;
  void ready?.then(() => v.webContents.executeJavaScript(js)).catch(() => {});
}

function drop() {
  if (view && win && !win.isDestroyed()) { win.removeListener("resize", place); win.contentView.removeChildView(view); }
  view?.webContents.close();
  view = null; win = null; ready = null;
}
