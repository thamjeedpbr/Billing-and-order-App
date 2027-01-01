import "server-only";
import type { ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { AppError } from "@/lib/errors";

/**
 * One of this app's own print pages as a PDF, printed by a Chromium on this machine (the VPS: deploy/vps/install-chrome.sh;
 * a shop PC: Edge or Chrome, which Windows already has). A browser is started for each PDF and closed after it, one at a
 * time, so nothing stays in memory between PDFs. Spoken to over its DevTools pipe, so no port is opened.
 *
 * The page is opened as the person who asked (their cookies, for this server only) with its scripts off. The page may
 * load only itself, this server's files and https pictures — nothing a template's own HTML could point at inside the network.
 */
const TIMEOUT_MS = 45_000, MAX_WAITING = 5;

const PLACES: Partial<Record<NodeJS.Platform, string[]>> = {
  linux: ["/opt/google/chrome/chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium"],
  darwin: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "/Applications/Chromium.app/Contents/MacOS/Chromium"],
  win32: [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ],
};

/** The browser to print with: PDF_CHROME (a path), else the usual places. */
async function findChrome(): Promise<string> {
  const { existsSync } = await import("node:fs");
  const found = [process.env.PDF_CHROME, ...(PLACES[process.platform] ?? [])].find((p) => p && existsSync(/* turbopackIgnore: true */ p));
  if (!found) throw new AppError(process.env.APP_RUNTIME === "desktop" ? "Install Google Chrome or Microsoft Edge on this PC to make PDF files." : "This server can't make PDF files yet: Chrome is not installed on it (deploy/vps/install-chrome.sh).");
  return found;
}

type Params = Record<string, unknown>;
type Reply = { id?: number; method?: string; params?: Params; result?: Params; error?: { message: string }; sessionId?: string };

/** DevTools protocol over the browser's pipe: JSON messages ended by a NUL byte. */
function connect(child: ChildProcess) {
  const out = child.stdio[3] as Writable, inp = child.stdio[4] as Readable;
  const waiting = new Map<number, { ok: (v: Params) => void; no: (e: Error) => void }>();
  const listeners: Array<(m: Reply) => void> = [];
  let n = 0, dead: Error | null = null, parts: Buffer[] = [];
  const fail = (e: Error) => { dead ??= e; for (const w of waiting.values()) w.no(dead); waiting.clear(); };
  inp.on("data", (chunk: Buffer) => {
    let from = 0;
    for (let at = chunk.indexOf(0); at >= 0; at = chunk.indexOf(0, from)) {
      const m = JSON.parse(Buffer.concat([...parts, chunk.subarray(from, at)]).toString("utf8")) as Reply;
      parts = []; from = at + 1;
      if (m.id == null) { for (const l of listeners) l(m); continue; }
      const w = waiting.get(m.id); waiting.delete(m.id);
      if (m.error) w?.no(new Error(m.error.message)); else w?.ok(m.result ?? {});
    }
    if (from < chunk.length) parts.push(chunk.subarray(from));
  });
  for (const s of [inp, out]) s.on("error", fail);
  child.once("error", fail);
  child.once("exit", (code, signal) => fail(new Error(`the browser stopped (${signal ?? code})`)));
  return {
    fail, on: (l: (m: Reply) => void) => void listeners.push(l),
    send: (method: string, params: Params = {}, sessionId?: string) => new Promise<Params>((ok, no) => {
      if (dead) return no(dead);
      const id = ++n; waiting.set(id, { ok, no });
      out.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    }),
  };
}

async function print(url: string, cookie: string): Promise<Uint8Array> {
  const exe = await findChrome();
  const [{ spawn }, { mkdtemp, rm }, { tmpdir }, { join }] = await Promise.all([import("node:child_process"), import("node:fs/promises"), import("node:os"), import("node:path")]);
  const home = await mkdtemp(join(tmpdir(), "bo-pdf-"));
  const child = spawn(/* turbopackIgnore: true */ exe, [
    "--headless", "--remote-debugging-pipe", `--user-data-dir=${home}`, "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--disable-dev-shm-usage",
    "--disable-extensions", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-breakpad", "--mute-audio", "--use-mock-keychain", "--password-store=basic", "--font-render-hinting=none",
  ], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], windowsHide: true, env: { ...process.env, HOME: home, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home } });
  let said = "";
  child.stderr?.on("data", (d: Buffer) => { said = (said + d.toString()).slice(-2000); });
  const gone = new Promise<void>((r) => { child.once("exit", () => r()); child.once("error", () => r()); });
  const cdp = connect(child);
  const timer = setTimeout(() => cdp.fail(new Error("timed out")), TIMEOUT_MS);
  try {
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true }) as { sessionId: string };
    const page = (method: string, params?: Params) => cdp.send(method, params, sessionId);
    const origin = new URL(url).origin;
    let status = 0;
    const loaded = new Promise<void>((ok) => cdp.on((m) => {
      if (m.sessionId !== sessionId) return;
      const p = m.params as { requestId: string; type?: string; resourceType?: string; request?: { url: string }; response?: { status: number } };
      if (m.method === "Page.loadEventFired") ok();
      if (m.method === "Network.responseReceived" && p.type === "Document") status = p.response!.status;
      if (m.method === "Fetch.requestPaused") {
        const to = p.request!.url;
        const allowed = p.resourceType === "Document" ? to === url : to.startsWith(`${origin}/`) || (p.resourceType === "Image" && to.startsWith("https://"));
        page(allowed ? "Fetch.continueRequest" : "Fetch.failRequest", { requestId: p.requestId, ...(allowed ? {} : { errorReason: "BlockedByClient" }) }).catch(() => {});
      }
    }));
    await Promise.all([page("Page.enable"), page("Network.enable"), page("Fetch.enable", { patterns: [{ urlPattern: "*" }] }), page("Emulation.setScriptExecutionDisabled", { value: true })]);
    const cookies = cookie.split(/;\s*/).filter((c) => c.includes("=")).map((c) => ({ name: c.slice(0, c.indexOf("=")), value: c.slice(c.indexOf("=") + 1), url: origin, httpOnly: true }));
    if (cookies.length) await page("Network.setCookies", { cookies });
    const nav = await page("Page.navigate", { url });
    if (nav.errorText) throw new Error(`could not open the print page: ${String(nav.errorText)}`);
    await Promise.race([loaded, gone.then(() => { throw new Error("the browser stopped"); }), new Promise((_, no) => setTimeout(() => no(new Error("the print page took too long")), TIMEOUT_MS - 5000).unref())]);
    if (status !== 200) throw new Error(`the print page answered ${status}`);
    await page("Runtime.evaluate", { expression: "document.fonts.ready.then(() => 1)", awaitPromise: true });
    const { data } = await page("Page.printToPDF", { printBackground: true, preferCSSPageSize: true, displayHeaderFooter: false, generateTaggedPDF: false, marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0 }) as { data: string };
    return new Uint8Array(Buffer.from(data, "base64"));
  } catch (e) {
    console.error(`[pdf] ${e instanceof Error ? e.message : e}${said ? ` — ${said.trim()}` : ""}`);
    throw new AppError("The PDF could not be made. Please try again.");
  } finally {
    clearTimeout(timer);
    child.kill("SIGKILL");
    await gone;
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }
}

// one browser at a time per server process: a queue of turns, not a connection or any I/O object
let last: Promise<unknown> = Promise.resolve(), waiting = 0;

/** `path`: a print page of this app ("/print/doc/sale/12?paper=a4"); `req`: the request that asked, for its cookies and port. */
export async function printPagePdf(path: string, req: Request): Promise<Uint8Array> {
  if (waiting >= MAX_WAITING) throw new AppError("Many PDFs are being made right now. Please try again in a minute.");
  const port = process.env.PORT || new URL(req.url).port || "3000";
  const cookie = req.headers.get("cookie") ?? "";
  waiting++;
  const mine = last.catch(() => {}).then(() => print(`http://127.0.0.1:${port}${path}`, cookie));
  last = mine;
  try { return await mine; } finally { waiting--; }
}
