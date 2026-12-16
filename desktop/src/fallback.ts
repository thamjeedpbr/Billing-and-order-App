import { Notification, type BrowserWindow } from "electron";
import type { OfflineHost, OfflineHosts } from "./config";
import { discoverLan, HUB_PORTS, scanLan } from "./lan-scan";

/**
 * Website → shop PC fallback (docs/18 §7d), for a counter on "Open the website" whose company has set a shop PC
 * (Settings › Business › Shop PC for offline).
 * - Every 5 s it asks whether the website answers. Two misses in a row (or a page that fails to load) → it checks the
 *   shop PCs in order and opens the first that answers and holds this business, on the same page path.
 * - While on the shop PC it keeps asking. Once the website answers twice in a row and nobody has touched the
 *   counter for 15 s (so a bill being typed is never cut off), it goes back to the website.
 * - If none of the saved addresses answers (the router gave the shop PC a new one), it looks for the shop PC on this
 *   PC's network on the hub ports — at most once every 30 s.
 * Nothing is copied by the counter: bills made on the shop PC are saved there, and the shop PC syncs them up itself.
 */

export const hostOrigin = (h: Pick<OfflineHost, "address" | "port">) => `http://${h.address}:${h.port}`;
const hostLabel = (h: OfflineHost) => (h.name ? `${h.name} (${h.address})` : h.address);

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const goodHost = (h: unknown): h is OfflineHost => {
  const x = h as OfflineHost;
  return !!x && typeof x.address === "string" && (IPV4.test(x.address) || (HOSTNAME.test(x.address) && !/^\d+(\.\d+)*$/.test(x.address)))
    && Number.isInteger(x.port) && x.port >= 1 && x.port <= 65535 && (x.name == null || typeof x.name === "string");
};

/** What the website hands over (window.desktop.rememberHosts) — checked here, since it arrives over IPC. */
export function cleanHosts(v: unknown): OfflineHosts | null {
  const x = v as Partial<OfflineHosts> | null;
  if (!x || typeof x.enabled !== "boolean" || !Array.isArray(x.hosts) || x.hosts.length > 5 || !x.hosts.every(goodHost)) return null;
  return {
    business: typeof x.business === "string" ? x.business.slice(0, 64) : "",
    name: typeof x.name === "string" ? x.name.slice(0, 120) : "",
    enabled: x.enabled,
    hosts: x.hosts.map((h) => ({ name: String(h.name ?? "").slice(0, 40), address: h.address.toLowerCase(), port: h.port })),
    savedAt: Date.now(),
  };
}

export type HostCheck = { ok: true; ms: number; hub: boolean; pc: string | null; business: string | null; /** its bill series (S1); W = it works on the cloud database; null = an older app */ node: string | null } | { ok: false; error: string };

/** Does that shop PC answer, and does it hold this business? `business` = the website's global id of the company. */
export async function checkHost(h: Pick<OfflineHost, "address" | "port">, business: string | null): Promise<HostCheck> {
  if (!goodHost({ ...h, name: "" })) return { ok: false, error: "Enter an IP address such as 192.168.1.20 and a port" };
  const t0 = Date.now();
  try {
    const r = await fetch(`${hostOrigin(h)}/api/health`, { signal: AbortSignal.timeout(2500), redirect: "manual", cache: "no-store" });
    const j = (await r.json().catch(() => null)) as { ok?: boolean; hub?: boolean; business?: string | null; node?: string | null; pc?: string } | null;
    if (!j || typeof j.ok !== "boolean") return { ok: false, error: `Something answers at ${h.address}:${h.port}, but it isn't the billing app` };
    if (!j.ok) return { ok: false, error: "The app on that PC is running, but its database isn't ready yet" };
    if (business && j.business && j.business !== business) return { ok: false, error: "That PC holds a different business — it must be connected to this business's website account (cloud sync)" };
    return { ok: true, ms: Date.now() - t0, hub: j.hub !== false, pc: typeof j.pc === "string" ? j.pc.slice(0, 40) : null, business: typeof j.business === "string" ? j.business.slice(0, 64) : null, node: typeof j.node === "string" ? j.node.slice(0, 8) : null };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    const code = err.cause?.code ?? "";
    if (err.name === "TimeoutError" || err.name === "AbortError" || code === "UND_ERR_CONNECT_TIMEOUT") return { ok: false, error: `No answer from ${h.address} — is that PC switched on and on this Wi-Fi?` };
    if (code === "ECONNREFUSED") return { ok: false, error: `${h.address} is there, but nothing answers on port ${h.port} — is the app open on it, with This PC › Share on shop Wi-Fi on?` };
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") return { ok: false, error: `Can't find a PC called ${h.address} on this network` };
    if (code === "EHOSTUNREACH" || code === "ENETUNREACH" || code === "EHOSTDOWN") return { ok: false, error: `${h.address} can't be reached from this PC — is it on the same Wi-Fi?` };
    return { ok: false, error: `Can't reach ${h.address}:${h.port} (${code || err.message})` };
  }
}

/**
 * Settings › Business › Find: the shop PCs of this business on this PC's network — any address, on the hub ports
 * (and any port already saved). A few seconds: every neighbour is tried at once, 128 at a time.
 */
export async function findHosts(business: string | null, ports: number[] = []): Promise<Array<OfflineHost & { ms: number; business: string | null; node: string | null; hub: boolean }>> {
  // the broadcast answer is quick; the scan finds a shop PC on Wi-Fi that drops broadcasts
  const [heard, scanned] = await Promise.all([discoverLan(), scanLan([...new Set([...HUB_PORTS, ...ports])])]);
  const open = [...new Map([...heard, ...scanned].map((o) => [`${o.address}:${o.port}`, o])).values()];
  const checked = await Promise.all(open.map(async (o) => ({ ...o, r: await checkHost(o, business) })));
  return checked.filter((c) => c.r.ok).map((c) => {
    const r = c.r as Extract<HostCheck, { ok: true }>;
    return { name: r.pc ?? "", address: c.address, port: c.port, ms: r.ms, business: r.business, node: r.node, hub: r.hub };
  }).sort((a, b) => a.ms - b.ms);
}

/** Does the website answer at all? A static file, so the check costs the website nothing. */
export async function websiteUp(appUrl: string): Promise<boolean> {
  try {
    const r = await fetch(new URL(`/favicon.ico?t=${Date.now()}`, appUrl), { method: "HEAD", signal: AbortSignal.timeout(4000), redirect: "manual", cache: "no-store" });
    return r.status < 500;
  } catch { return false; }
}

const TICK_MS = 5_000;
const IDLE_MS = 15_000;

export type Fallback = {
  /** The shop PC's origin while the counter is on it, else null. */
  origin: () => string | null;
  status: () => string;
  /** A page of the website or the shop PC failed to load: check now. */
  loadFailed: () => void;
  input: () => void;
  pageLoaded: () => void;
  toHostNow: () => Promise<void>;
  toWebsiteNow: () => void;
  stop: () => void;
};

export function startFallback(d: {
  appUrl: string;
  hosts: () => OfflineHosts | null;
  window: () => BrowserWindow | null;
  offlinePage: (query: Record<string, string>) => void;
  isOfflinePage: (url: string) => boolean;
  changed: () => void;
  /** tests only: shorter waits */
  tickMs?: number; idleMs?: number; scanEveryMs?: number;
}): Fallback {
  const tickMs = d.tickMs ?? TICK_MS, idleMs = d.idleMs ?? IDLE_MS;
  let via: { host: OfflineHost; origin: string } | null = null;
  let down = 0, up = 0, hostMiss = 0, busy = false, stopped = false, lastInput = Date.now(), lastScan = 0;
  const website = new URL(d.appUrl).origin;
  const list = () => { const h = d.hosts(); return h?.enabled && h.hosts.length ? h : null; };
  const notify = (body: string) => { if (Notification.isSupported()) new Notification({ title: "Quikpair ERP", body, silent: true }).show(); };

  // the page path to carry over (/pos stays /pos), from the website, the shop PC, or the offline screen's ?url=
  const path = () => {
    const cur = d.window()?.webContents.getURL() ?? "";
    try {
      let u = new URL(cur);
      if (d.isOfflinePage(cur)) u = new URL(u.searchParams.get("url") || "/", website);
      if (u.origin === website || u.origin === via?.origin) return u.pathname + u.search;
    } catch { /* not a URL yet */ }
    return "/";
  };

  async function toHost(h: OfflineHosts) {
    const candidates = async function* () {
      for (const host of h.hosts) yield host;
      // none of the saved addresses: look for the shop PC on this network (its address may have changed)
      if (Date.now() - lastScan < (d.scanEveryMs ?? 30_000)) return;
      lastScan = Date.now();
      for (const f of await findHosts(h.business || null, h.hosts.map((x) => x.port))) yield { name: f.name || h.hosts[0]?.name || "", address: f.address, port: f.port };
    };
    for await (const host of candidates()) {
      if (stopped) return;
      const r = await checkHost(host, h.business || null);
      if (!r.ok) continue;
      const p = path();
      via = { host, origin: hostOrigin(host) }; hostMiss = 0; up = 0;
      await d.window()?.loadURL(via.origin + p).catch(() => {});
      notify(`No internet — switched to the shop PC ${hostLabel(host)}. Bills are saved there.`);
      d.changed();
      return;
    }
    // no shop PC answers either: the offline screen says so (it keeps trying the website; we keep trying the PCs)
    const cur = d.window()?.webContents.getURL() ?? "";
    if (!d.isOfflinePage(cur)) d.offlinePage({ url: website + path(), host: h.hosts.map(hostLabel).join(", ") });
  }

  function toWebsite(why: "back" | "asked" | "off") {
    const p = path();
    via = null; up = 0; down = 0;
    void d.window()?.loadURL(website + p).catch(() => {});
    if (why === "back") notify("The internet is back — this counter is on the website again.");
    d.changed();
  }

  async function tick() {
    if (busy || stopped) return;
    busy = true;
    try {
      const h = list();
      if (!via) {
        if (!h) { down = 0; return; }
        if (await websiteUp(d.appUrl)) { down = 0; return; }
        if (++down < 2) return;
        await toHost(h);
        return;
      }
      if (!h) { toWebsite("off"); return; }
      if (await websiteUp(d.appUrl)) {
        if (++up >= 2 && Date.now() - lastInput >= idleMs) toWebsite("back");
        return;
      }
      up = 0;
      // the shop PC itself went away: the next one, or the offline screen
      const r = await checkHost(via.host, h.business || null);
      if (r.ok) { hostMiss = 0; return; }
      if (++hostMiss < 2) return;
      via = null; d.changed();
      await toHost(h);
    } finally { busy = false; }
  }

  const timer = setInterval(() => void tick(), tickMs);

  return {
    origin: () => via?.origin ?? null,
    status: () => {
      const h = list();
      if (via) return `On the shop PC ${hostLabel(via.host)} — no internet`;
      if (!h) return "No shop PC set for offline (Settings › Business on the website)";
      return `On the website — offline it switches to ${h.hosts.map(hostLabel).join(", then ")}`;
    },
    loadFailed: () => { if (!via) down = Math.max(down, 1); else hostMiss = Math.max(hostMiss, 1); void tick(); },
    input: () => { lastInput = Date.now(); },
    pageLoaded: () => {
      const wc = d.window()?.webContents;
      if (!via || !wc || !wc.getURL().startsWith(via.origin)) return;
      // a small note so staff know where their bills go; not clickable, never covers a button
      const text = JSON.stringify(`No internet — working on the shop PC ${hostLabel(via.host)}. Bills are saved there and reach the website later.`);
      void wc.executeJavaScript(`(() => { if (document.getElementById("__shop_pc_note")) return; const n = document.createElement("div"); n.id = "__shop_pc_note";
        n.textContent = ${text}; n.style.cssText = "position:fixed;left:8px;bottom:8px;z-index:2147483647;pointer-events:none;background:#0B3D91;color:#fff;font:600 12px/1.3 system-ui,sans-serif;padding:6px 10px;border-radius:8px;max-width:60vw;opacity:.92";
        document.body.appendChild(n); })()`).catch(() => {});
    },
    toHostNow: async () => { const h = list(); if (h && !via) { await toHost(h); if (!via) notify("No shop PC answers right now."); } },
    toWebsiteNow: () => { if (via) toWebsite("asked"); },
    stop: () => { stopped = true; clearInterval(timer); },
  };
}
