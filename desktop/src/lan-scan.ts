import dgram from "node:dgram";
import net from "node:net";
import os from "node:os";

/**
 * Finding the shop PC on the Wi-Fi (docs/18 §7d) without anyone typing its address.
 * - HUB_PORTS: the shop PC listens on the first of these that is free on it (3017 normally); a counter looks on all.
 *   They sit below 49152, where neither Windows nor macOS hands out ports on its own, but another program — or
 *   Windows reserving a block for Hyper-V / WSL / Docker — can still hold one, hence the spares.
 * - scanLan: every address of this PC's own network(s), at most the 254 around it, on those ports.
 * - Discovery (faster, and beyond a /24): a counter or tablet broadcasts DISCOVER_ASK on UDP DISCOVERY_PORT; the shop PC
 *   (answerDiscovery, while it shares on Wi-Fi) answers with its port and name. The answer is only a hint — the asker
 *   still checks /api/health (which business, is it ready) before using it. Wi-Fi that blocks broadcasts still has the scan.
 */
export const HUB_PORTS = [3017, 3018, 3019];

const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
const rank = (a: string) => (a.startsWith("192.168.") ? 0 : a.startsWith("10.") ? 1 : 2);

/** This PC's addresses on a home / shop network (no loopback, link-local, or public), the likeliest Wi-Fi first. */
export function lanAddresses(): Array<{ address: string; netmask: string }> {
  return Object.values(os.networkInterfaces()).flat()
    .filter((a): a is os.NetworkInterfaceInfoIPv4 => !!a && a.family === "IPv4" && !a.internal && PRIVATE.test(a.address))
    .map((a) => ({ address: a.address, netmask: a.netmask }))
    .sort((x, y) => rank(x.address) - rank(y.address));
}

const toInt = (ip: string) => ip.split(".").reduce((n, p) => (n << 8) + Number(p), 0) >>> 0;
const toIp = (n: number) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join(".");

/** The other addresses of the network an address is on — a wider network is cut to the /24 around it. */
export function neighbours(address: string, netmask: string): string[] {
  const prefix = Math.max(24, netmask.split(".").reduce((n, p) => n + Number(p).toString(2).split("").filter((b) => b === "1").length, 0));
  if (prefix >= 31) return [];
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  const base = (toInt(address) & mask) >>> 0;
  const out: string[] = [];
  for (let i = 1; i < 2 ** (32 - prefix) - 1; i++) out.push(toIp(base + i));
  return out;
}

export function portOpen(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok: boolean) => { s.destroy(); resolve(ok); };
    s.setTimeout(timeoutMs, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

/** Can this PC listen on that port for the whole network? (false when another program or Windows holds it) */
export function portFree(port: number, host = "0.0.0.0"): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.listen(port, host, () => s.close(() => resolve(true)));
  });
}

/** Every address:port on this PC's network(s) where something accepts a connection on one of `ports`. */
export async function scanLan(ports: number[], opts: { timeoutMs?: number; concurrency?: number; addresses?: Array<{ address: string; netmask: string }> } = {}): Promise<Array<{ address: string; port: number }>> {
  const nets = opts.addresses ?? lanAddresses();
  const targets = [...new Set(nets.flatMap((n) => neighbours(n.address, n.netmask)))].flatMap((address) => ports.map((port) => ({ address, port })));
  const found: Array<{ address: string; port: number }> = [];
  let next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const t = targets[next++]!;
      if (await portOpen(t.address, t.port, opts.timeoutMs ?? 400)) found.push(t);
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 128, targets.length) }, worker));
  return found;
}

export const DISCOVERY_PORT = 3017; // UDP — a different port space from the app's TCP 3017
export const DISCOVER_ASK = "BILLING-ORDERS?";

/** The shop PC: answer "who's there?" on the Wi-Fi with this PC's app port and name. Returns stop(). */
export function answerDiscovery(info: () => { port: number } | null): () => void {
  const s = dgram.createSocket({ type: "udp4", reuseAddr: true });
  s.on("error", () => { try { s.close(); } catch { /* already closed */ } });
  s.on("message", (msg, from) => {
    const i = info();
    if (!i || msg.toString("utf8").trim() !== DISCOVER_ASK) return;
    s.send(JSON.stringify({ app: "billing-orders", port: i.port, pc: os.hostname().slice(0, 40) }), from.port, from.address);
  });
  s.bind(DISCOVERY_PORT, "0.0.0.0");
  return () => { try { s.close(); } catch { /* already closed */ } };
}

/** The directed broadcast address of a network (192.168.1.255 for 192.168.1.20 / 255.255.255.0). */
export const broadcastOf = (address: string, netmask: string) => toIp((toInt(address) | (~toInt(netmask) >>> 0)) >>> 0);

/** A counter: ask the Wi-Fi who's a shop PC; every answer within `ms`. Nothing on networks that drop broadcasts. */
export function discoverLan(ms = 1200, opts: { addresses?: Array<{ address: string; netmask: string }> } = {}): Promise<Array<{ address: string; port: number }>> {
  return new Promise((resolve) => {
    const found = new Map<string, { address: string; port: number }>();
    const s = dgram.createSocket("udp4");
    const done = () => { try { s.close(); } catch { /* closed */ } resolve([...found.values()]); };
    s.on("error", done);
    s.on("message", (msg, from) => {
      try {
        const j = JSON.parse(msg.toString("utf8")) as { app?: string; port?: number };
        if (j.app === "billing-orders" && Number.isInteger(j.port) && j.port! > 0 && j.port! < 65536) found.set(`${from.address}:${j.port}`, { address: from.address, port: j.port! });
      } catch { /* not ours */ }
    });
    s.bind(0, () => {
      s.setBroadcast(true);
      const to = new Set(["255.255.255.255", ...(opts.addresses ?? lanAddresses()).map((n) => broadcastOf(n.address, n.netmask))]);
      for (const a of to) s.send(DISCOVER_ASK, DISCOVERY_PORT, a, () => { /* unreachable network: ignore */ });
      setTimeout(done, ms);
    });
  });
}
