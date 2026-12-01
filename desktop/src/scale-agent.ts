import { app } from "electron";
import { promises as fs } from "node:fs";
import net from "node:net";
import path from "node:path";

/**
 * docs/35 — Weighing scales from the desktop app: with a print-agent key, this PC also does the website's scale sends
 * for its shop — sends item lines to a scale's IP and port (waiting for its answer when set), or writes the import
 * file into the scale software's folder — and reports each one back. Same steps as src/lib/scales/run.ts (the
 * desktop app's own server); keep the two in step.
 */
type Payload =
  | { connection: "tcp"; ip: string; port: number; frames: string[]; waitReply: boolean; replyTimeoutMs: number; delayMs: number }
  | { connection: "folder"; folder: string; fileName: string; data: string };
type Result = { ok: boolean; error?: string; reply?: string };

export const scaleStatus = { done: 0, failed: 0, lastAt: null as number | null, lastError: null as string | null };

const show = (b: Uint8Array) => {
  const printable = Array.from(b).every((c) => c === 9 || c === 10 || c === 13 || (c >= 32 && c < 127));
  return printable ? Buffer.from(b).toString("latin1").trim() : Array.from(b, (c) => c.toString(16).padStart(2, "0")).join(" ");
};

function sendFrames(p: Extract<Payload, { connection: "tcp" }>): Promise<Result> {
  const frames = p.frames.map((f) => Buffer.from(f, "base64"));
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: p.ip, port: p.port });
    const replies: string[] = [];
    let done = false, pending: ((b: Buffer | null) => void) | null = null;
    const finish = (r: Result) => { if (done) return; done = true; sock.destroy(); resolve({ ...r, reply: replies.length ? replies.join(" | ").slice(0, 2000) : undefined }); };
    sock.setTimeout(4000, () => { if (!pending) finish({ ok: false, error: `Scale ${p.ip}:${p.port} did not answer — is it on and on the network?` }); });
    sock.once("error", (e: NodeJS.ErrnoException) => finish({ ok: false, error: e.code === "ECONNREFUSED" ? `Scale ${p.ip}:${p.port} refused the connection — check the port` : `Scale ${p.ip}:${p.port} can't be reached (${e.code ?? e.message})` }));
    sock.on("data", (b: Buffer) => { const w = pending; pending = null; if (w) w(b); else replies.push(show(b)); });
    const waitReply = () => new Promise<Buffer | null>((res) => { pending = res; setTimeout(() => { if (pending === res) { pending = null; res(null); } }, p.replyTimeoutMs); });
    sock.once("connect", async () => {
      sock.setTimeout(0);
      try {
        for (const [n, f] of frames.entries()) {
          await new Promise<void>((res, rej) => sock.write(f, (e) => (e ? rej(e) : res())));
          if (p.waitReply) {
            const r = await waitReply();
            if (!r) return finish({ ok: false, error: `The scale did not answer line ${n + 1} of ${frames.length}` });
            replies.push(show(r));
            if (r.length && r[0] === 0x15) return finish({ ok: false, error: `The scale refused line ${n + 1} (NAK)` });
          }
          if (p.delayMs) await new Promise((res) => setTimeout(res, p.delayMs));
        }
        if (!p.waitReply && frames.length) await new Promise((res) => setTimeout(res, 150));
        sock.end();
        finish({ ok: true });
      } catch (e) { finish({ ok: false, error: e instanceof Error ? e.message : String(e) }); }
    });
  });
}

async function writeFile(p: Extract<Payload, { connection: "folder" }>): Promise<Result> {
  if (!path.isAbsolute(p.folder)) return { ok: false, error: `Give the folder's full path (${p.folder})` };
  if (p.fileName.includes("/") || p.fileName.includes("\\") || p.fileName.startsWith(".")) return { ok: false, error: "Bad file name" };
  try {
    const st = await fs.stat(p.folder).catch(() => null);
    if (!st?.isDirectory()) return { ok: false, error: `Folder ${p.folder} doesn't exist on this PC` };
    const tmp = path.join(p.folder, `.${p.fileName}.part`), dest = path.join(p.folder, p.fileName);
    await fs.writeFile(tmp, Buffer.from(p.data, "base64"));
    await fs.rename(tmp, dest);
    return { ok: true, reply: `Wrote ${dest}` };
  } catch (e) { return { ok: false, error: `Couldn't write in ${p.folder} (${(e as NodeJS.ErrnoException).code ?? (e as Error).message})` }; }
}

/** One collect-and-send round against the website. A website without the scales routes (older) answers 404: nothing to do. */
export async function collectScalesOnce(appUrl: string, key: string): Promise<{ done: number; failed: number }> {
  const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  const r = await fetch(`${appUrl}/api/scales/jobs/claim`, { method: "POST", headers, body: JSON.stringify({ version: app.getVersion() }), signal: AbortSignal.timeout(15_000) });
  if (r.status === 404) return { done: 0, failed: 0 };
  const body = (await r.json().catch(() => ({ ok: false }))) as { ok: boolean; jobs?: Array<{ id: number; payload: Payload }> };
  if (!body.ok) return { done: 0, failed: 0 };
  let done = 0, failed = 0;
  for (const j of body.jobs ?? []) {
    const res = j.payload.connection === "tcp" ? await sendFrames(j.payload) : await writeFile(j.payload);
    if (res.ok) done++; else { failed++; scaleStatus.lastError = res.error ?? null; }
    await fetch(`${appUrl}/api/scales/jobs/${j.id}/ack`, { method: "POST", headers, body: JSON.stringify({ success: res.ok, error: res.error, reply: res.reply }) }).catch(() => {});
  }
  if (done || failed) { scaleStatus.done += done; scaleStatus.failed += failed; scaleStatus.lastAt = Date.now(); }
  return { done, failed };
}
