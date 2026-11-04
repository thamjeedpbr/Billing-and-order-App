import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";

// fallback.ts imports the shell's own Electron (desktop/node_modules, absent where only the web app is installed)
const electron = vi.hoisted(() => () => ({ Notification: class { static isSupported() { return false; } show() {} } }));
vi.mock("electron", electron);
vi.mock("../desktop/node_modules/electron/index.js", electron);
const { checkHost, cleanHosts, startFallback, websiteUp } = await import("../desktop/src/fallback");
const { offlineHosts, offlineHostsSchema } = await import("@/lib/offline-hosts");
const { answerDiscovery, broadcastOf, DISCOVER_ASK, DISCOVERY_PORT, neighbours, portFree, scanLan } = await import("../desktop/src/lan-scan");
const dgram = await import("node:dgram");

/** A tiny stand-in for the website (favicon) or a shop PC (/api/health). */
function server(handler: http.RequestListener) {
  const s = http.createServer(handler);
  return { s, start: () => new Promise<number>((ok) => s.listen(0, "127.0.0.1", () => ok((s.address() as AddressInfo).port))), stop: () => new Promise<void>((ok) => s.close(() => ok())) };
}
const BIZ = "11111111-2222-3333-4444-555555555555";
const hub = server((req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(req.url === "/api/health" ? { ok: true, db: "up", hub: true, business: BIZ } : {})); });
const other = server((_req, res) => { res.end("<html>router login</html>"); });
let hubPort = 0, otherPort = 0, closedPort = 0;
beforeAll(async () => {
  hubPort = await hub.start(); otherPort = await other.start();
  const c = server(() => {}); closedPort = await c.start(); await c.stop();
});
afterAll(async () => { await hub.stop(); await other.stop(); });

describe("shop PC fallback (docs/18 §7d)", () => {
  it("company setting: IP / name + port, nothing else", () => {
    expect(offlineHostsSchema.safeParse({ enabled: true, hosts: [{ name: "Counter 1", address: "192.168.1.20", port: "3017" }] }).success).toBe(true);
    expect(offlineHostsSchema.safeParse({ enabled: true, hosts: [{ name: "", address: "shop-pc.local", port: 3017 }] }).success).toBe(true);
    for (const address of ["192.168.1.300", "http://192.168.1.20", "192.168.1.20/x", "1.2.3", ""]) expect(offlineHostsSchema.safeParse({ enabled: true, hosts: [{ name: "", address, port: 3017 }] }).success, address).toBe(false);
    expect(offlineHostsSchema.safeParse({ enabled: true, hosts: [{ name: "", address: "10.0.0.2", port: 70000 }] }).success).toBe(false);
    expect(offlineHosts({ offline_hosts: { enabled: "yes" } })).toEqual({ enabled: false, hosts: [] });
    expect(cleanHosts({ enabled: true, business: BIZ, name: "Shop", hosts: [{ name: "PC", address: "file:///etc", port: 1 }] })).toBeNull();
  });

  it("Check: reachable, another business, not the app, nothing listening", async () => {
    expect(await checkHost({ address: "127.0.0.1", port: hubPort }, BIZ)).toMatchObject({ ok: true, hub: true });
    expect(await checkHost({ address: "127.0.0.1", port: hubPort }, "99999999-2222-3333-4444-555555555555")).toMatchObject({ ok: false, error: expect.stringContaining("different business") });
    expect(await checkHost({ address: "127.0.0.1", port: otherPort }, BIZ)).toMatchObject({ ok: false, error: expect.stringContaining("isn't the billing app") });
    expect(await checkHost({ address: "127.0.0.1", port: closedPort }, BIZ)).toMatchObject({ ok: false, error: expect.stringContaining(`port ${closedPort}`) });
  });

  it("website down → the shop PC on the same page; back on the website once it answers and nobody is typing", async () => {
    let webUp = false;
    const web = server((_req, res) => { res.statusCode = webUp ? 200 : 503; res.end(); });
    const webPort = await web.start();
    const appUrl = `http://localhost:${webPort}`;
    expect(await websiteUp(appUrl)).toBe(false);
    let url = `${appUrl}/pos?x=1`;
    const win = { webContents: { getURL: () => url, executeJavaScript: async () => {} }, loadURL: vi.fn(async (u: string) => { url = u; }) };
    const f = startFallback({
      appUrl, window: () => win as never, changed: () => {}, offlinePage: () => {}, isOfflinePage: () => false, tickMs: 50, idleMs: 300,
      hosts: () => ({ business: BIZ, name: "Shop", enabled: true, savedAt: 0, hosts: [{ name: "Dead PC", address: "127.0.0.1", port: closedPort }, { name: "Counter 1", address: "127.0.0.1", port: hubPort }] }),
    });
    try {
      f.loadFailed();
      await vi.waitFor(() => expect(f.origin()).toBe(`http://127.0.0.1:${hubPort}`), { timeout: 3000 });
      expect(url).toBe(`http://127.0.0.1:${hubPort}/pos?x=1`); // skipped the PC that doesn't answer
      webUp = true;
      // typing keeps it on the shop PC
      const typing = setInterval(() => f.input(), 50);
      await new Promise((r) => setTimeout(r, 600));
      expect(f.origin()).not.toBeNull();
      clearInterval(typing);
      await vi.waitFor(() => expect(f.origin()).toBeNull(), { timeout: 3000 });
      expect(url).toBe(`${appUrl}/pos?x=1`);
    } finally { f.stop(); await web.stop(); }
  });

  it("finding the shop PC: the addresses around this PC, and who answers on the port", async () => {
    expect(neighbours("192.168.1.37", "255.255.255.0")).toHaveLength(254);
    expect(neighbours("192.168.1.37", "255.255.255.0")[0]).toBe("192.168.1.1");
    expect(neighbours("10.4.9.200", "255.0.0.0")).toEqual(neighbours("10.4.9.1", "255.255.255.0")); // a wide network: only the /24 around
    expect(neighbours("192.168.5.66", "255.255.255.192").at(-1)).toBe("192.168.5.126");
    expect(await scanLan([hubPort, closedPort], { addresses: [{ address: "127.0.0.1", netmask: "255.255.255.0" }], timeoutMs: 200 }))
      .toContainEqual({ address: "127.0.0.1", port: hubPort });
  });

  it("the shop PC's port: taken → not free", async () => {
    expect(await portFree(hubPort, "127.0.0.1")).toBe(false);
    expect(await portFree(closedPort, "127.0.0.1")).toBe(true);
  });

  it("discovery: the shop PC answers \"who's there?\" with its port; anything else is ignored", async () => {
    expect(broadcastOf("192.168.1.37", "255.255.255.0")).toBe("192.168.1.255");
    expect(broadcastOf("10.4.9.200", "255.255.252.0")).toBe("10.4.11.255");
    let sharing = true;
    const stop = answerDiscovery(() => (sharing ? { port: 3018 } : null));
    const askOnce = (text: string) => new Promise<string | null>((resolve) => {
      const s = dgram.createSocket("udp4");
      let over = false;
      const end = (v: string | null) => { if (over) return; over = true; s.close(); resolve(v); };
      s.on("message", (m) => end(m.toString()));
      s.bind(0, () => { s.send(text, DISCOVERY_PORT, "127.0.0.1"); setTimeout(() => end(null), 400); });
    });
    try {
      await new Promise((r) => setTimeout(r, 50)); // bound
      const a = JSON.parse((await askOnce(DISCOVER_ASK))!);
      expect(a).toMatchObject({ app: "billing-orders", port: 3018 });
      expect(typeof a.pc).toBe("string");
      expect(await askOnce("hello")).toBeNull();
      sharing = false; // Share on shop Wi-Fi turned off: silent
      expect(await askOnce(DISCOVER_ASK)).toBeNull();
    } finally { stop(); }
  });
});
