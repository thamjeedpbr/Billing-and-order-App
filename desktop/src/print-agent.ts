import { app, safeStorage } from "electron";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { listen, type Live } from "./realtime";
import { dataDir } from "./companies";
import { collectScalesOnce } from "./scale-agent";

/**
 * Kitchen printing from the desktop app (kitchen-orders.md §3):
 * - runLocalPrinting: this PC's own orders (mode "local") — the local server prints its queue; asked every 2 s.
 * - the website print agent: with a print-agent key (Settings › Printers on the website), this PC also prints the
 *   website's orders for its shop — it collects them the moment the website pings the shop's live channel (and every
 *   minute as a safety net), sends the bytes to the network printer, and reports each one back.
 */

export function runLocalPrinting(url: string, jobSecret: string): NodeJS.Timeout {
  let busy = false;
  return setInterval(() => {
    if (busy) return;
    busy = true;
    void fetch(`${url}/api/print/run`, { method: "POST", headers: { Authorization: `Bearer ${jobSecret}` } }).catch(() => {}).finally(() => { busy = false; });
  }, 2_000);
}

// ---- the key (kept encrypted like the device token) ----
const keyFile = () => path.join(dataDir(), "print-agent.key"); // the open company's (docs/39)
export const KEY_FORMAT = /^BOPA-\d+-[A-Za-z0-9_-]{30,}$/;
export function readAgentKey(): string | null {
  if (!existsSync(keyFile())) return null;
  const raw = readFileSync(keyFile());
  try { return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString(); } catch { return null; }
}
export const saveAgentKey = (key: string) => writeFileSync(keyFile(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(key) : Buffer.from(key), { mode: 0o600 });
export const clearAgentKey = () => rmSync(keyFile(), { force: true });

export type AgentStatus = { state: "off" | "connecting" | "on" | "error"; message: string; printed: number; failed: number; lastAt: number | null };
export const agentStatus: AgentStatus = { state: "off", message: "Not set up", printed: 0, failed: 0, lastAt: null };

function sendRaw(host: string, port: number, data: Buffer, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port });
    let done = false;
    const finish = (err?: Error) => { if (done) return; done = true; sock.destroy(); if (err) reject(err); else resolve(); };
    sock.setTimeout(timeoutMs, () => finish(new Error(`Printer ${host}:${port} did not answer — is it on and connected?`)));
    sock.once("error", (e: NodeJS.ErrnoException) => finish(new Error(`Printer ${host}:${port} can't be reached (${e.code ?? e.message})`)));
    sock.once("connect", () => sock.end(data, () => finish()));
  });
}

type Claim = { ok: boolean; error?: string; jobs?: Array<{ id: number; printer: { name: string; ip: string | null; port: number }; data: string }>; live?: Live | null };

/** One collect-and-print round against the website. Throws with the website's reason when the key is refused. */
export async function collectOnce(appUrl: string, key: string): Promise<{ printed: number; failed: number; live: Live | null }> {
  const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  const r = await fetch(`${appUrl}/api/print/jobs/claim`, { method: "POST", headers, body: JSON.stringify({ version: app.getVersion() }), signal: AbortSignal.timeout(15_000) });
  const body = (await r.json().catch(() => ({ ok: false, error: `The website answered ${r.status}` }))) as Claim;
  if (!body.ok) throw Object.assign(new Error(body.error ?? "The website refused the print-agent key"), { refused: r.status === 401 });
  let printed = 0, failed = 0;
  for (const j of body.jobs ?? []) {
    let error: string | undefined;
    try { if (!j.printer.ip) throw new Error(`${j.printer.name} has no IP address`); await sendRaw(j.printer.ip, j.printer.port || 9100, Buffer.from(j.data, "base64")); printed++; }
    catch (e) { error = e instanceof Error ? e.message : String(e); failed++; }
    await fetch(`${appUrl}/api/print/jobs/${j.id}/ack`, { method: "POST", headers, body: JSON.stringify({ success: !error, error }) }).catch(() => {});
  }
  return { printed, failed, live: body.live ?? null };
}

/** Run the website print agent until the returned stop() is called. */
export function startAgent(appUrl: string, key: string): () => void {
  let stopped = false, running = false, again = false, liveUp = false, last = 0, liveKey = "";
  let unlisten: (() => void) | null = null;
  Object.assign(agentStatus, { state: "connecting", message: "Connecting to the website…" });
  const round = async () => {
    if (stopped) return;
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        again = false;
        last = Date.now();
        try {
          const r = await collectOnce(appUrl, key);
          agentStatus.printed += r.printed; agentStatus.failed += r.failed;
          // docs/35: the same round sends the website's queued scale updates for this shop (never stops the printing)
          await collectScalesOnce(appUrl, key).catch(() => {});
          if (r.printed || r.failed) agentStatus.lastAt = Date.now();
          Object.assign(agentStatus, { state: "on", message: liveUp ? "Printing website orders as they arrive" : "Printing website orders (checking every 10 s)" });
          const k = r.live ? `${r.live.url}|${r.live.topic}` : "";
          if (k !== liveKey) {
            unlisten?.(); unlisten = null; liveKey = k; liveUp = false;
            if (r.live) unlisten = listen(r.live, () => { again = true; void round(); }, (up) => { liveUp = up; });
          }
        } catch (e) {
          const refused = (e as { refused?: boolean }).refused;
          Object.assign(agentStatus, { state: "error", message: refused ? `${(e as Error).message} — create a new key on the website` : `Can't reach the website — retrying (${(e as Error).message})` });
          if (refused) { stop(); return; }
        }
      } while (again && !stopped);
    } finally { running = false; }
  };
  const timer = setInterval(() => { if (Date.now() - last >= (liveUp ? 60_000 : 10_000)) void round(); }, 5_000);
  const stop = () => { stopped = true; clearInterval(timer); unlisten?.(); unlisten = null; if (agentStatus.state !== "error") Object.assign(agentStatus, { state: "off", message: "Stopped" }); };
  void round();
  return stop;
}
