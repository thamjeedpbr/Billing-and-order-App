import "server-only";
import net from "node:net";
import { promises as fs } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { isDirectDesktop, type Db } from "@/lib/db/client";
import { printerReachable } from "@/lib/print/send";
import type { ScaleJobPayload } from "@/lib/db/schema";
import { ackScaleJob, claimScaleJobs, queueAutoSends } from "@/lib/services/scales";

/**
 * docs/35 — doing one scale send on the shop PC: open the scale's port and send each line (waiting for its answer
 * when the scale replies), or write the file into the scale software's folder. The desktop app's website agent
 * (desktop/src/scale-agent.ts) does the same; keep the two in step.
 */
export type ScaleRunResult = { ok: boolean; error?: string; reply?: string };

export function sendFrames(host: string, port: number, frames: Uint8Array[], opts: { waitReply: boolean; replyTimeoutMs: number; delayMs: number }, connectTimeoutMs = 4000): Promise<ScaleRunResult> {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    const replies: string[] = [];
    let done = false, pending: ((b: Buffer | null) => void) | null = null;
    const finish = (r: ScaleRunResult) => { if (done) return; done = true; sock.destroy(); resolve({ ...r, reply: replies.length ? replies.join(" | ").slice(0, 2000) : undefined }); };
    sock.setTimeout(connectTimeoutMs, () => { if (!pending) finish({ ok: false, error: `Scale ${host}:${port} did not answer — is it on and on the network?` }); });
    sock.once("error", (e: NodeJS.ErrnoException) => finish({ ok: false, error: e.code === "ECONNREFUSED" ? `Scale ${host}:${port} refused the connection — check the port` : `Scale ${host}:${port} can't be reached (${e.code ?? e.message})` }));
    sock.on("data", (b: Buffer) => { const p = pending; pending = null; if (p) p(b); else replies.push(show(b)); });
    const waitReply = () => new Promise<Buffer | null>((res) => { pending = res; setTimeout(() => { if (pending === res) { pending = null; res(null); } }, opts.replyTimeoutMs); });
    sock.once("connect", async () => {
      sock.setTimeout(0);
      try {
        for (const [n, f] of frames.entries()) {
          await new Promise<void>((res, rej) => sock.write(Buffer.from(f), (e) => (e ? rej(e) : res())));
          if (opts.waitReply) {
            const r = await waitReply();
            if (!r) return finish({ ok: false, error: `The scale did not answer line ${n + 1} of ${frames.length}` });
            replies.push(show(r));
            if (r.length && (r[0] === 0x15 /* NAK */)) return finish({ ok: false, error: `The scale refused line ${n + 1} (NAK)` });
          }
          if (opts.delayMs) await new Promise((res) => setTimeout(res, opts.delayMs));
        }
        // a short wait so a scale's last answer reaches the log
        if (!opts.waitReply && frames.length) await new Promise((res) => setTimeout(res, 150));
        sock.end();
        finish({ ok: true });
      } catch (e) { finish({ ok: false, error: e instanceof Error ? e.message : String(e) }); }
    });
  });
}

/** A scale's answer as text where it is printable, else hex (ACK = 06). */
export function show(b: Uint8Array): string {
  const printable = Array.from(b).every((c) => c === 9 || c === 10 || c === 13 || (c >= 32 && c < 127));
  return printable ? Buffer.from(b).toString("latin1").trim() : Array.from(b, (c) => c.toString(16).padStart(2, "0")).join(" ");
}

export async function writeScaleFile(folder: string, fileName: string, data: Uint8Array): Promise<ScaleRunResult> {
  if (!path.isAbsolute(folder)) return { ok: false, error: `Give the folder's full path (${folder})` };
  if (fileName.includes("/") || fileName.includes("\\") || fileName.startsWith(".")) return { ok: false, error: "Bad file name" };
  try {
    const st = await fs.stat(folder).catch(() => null);
    if (!st?.isDirectory()) return { ok: false, error: `Folder ${folder} doesn't exist on this PC` };
    // write beside it, then rename: the scale software never reads half a file
    const tmp = path.join(folder, `.${fileName}.part`), dest = path.join(folder, fileName);
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, dest);
    return { ok: true, reply: `Wrote ${dest}` };
  } catch (e) { return { ok: false, error: `Couldn't write in ${folder} (${(e as NodeJS.ErrnoException).code ?? (e as Error).message})` }; }
}

export function runScalePayload(p: ScaleJobPayload): Promise<ScaleRunResult> {
  if (p.connection === "tcp") return sendFrames(p.ip, p.port, p.frames.map((f) => Buffer.from(f, "base64")), p);
  return writeScaleFile(p.folder, p.fileName, Buffer.from(p.data, "base64"));
}

const reach = new Map<string, { ok: boolean; at: number }>();
async function reachableScales(db: Db, businessId: number): Promise<number[]> {
  const rows = await db.execute<{ id: number; connection: string; ip: string | null; port: number | null; folder: string | null }>(sql`
    select id, connection, ip_address as ip, port, folder_path as folder from scale_devices where business_id = ${businessId} and deleted_at is null and is_active and connection <> 'file'`);
  const now = Date.now();
  const ok = await Promise.all(rows.map(async (r) => {
    const key = r.connection === "tcp" ? `${r.ip}:${r.port}` : `dir:${r.folder}`;
    const known = reach.get(key);
    if (known && now - known.at < 20_000) return known.ok;
    const answer = r.connection === "tcp" ? !!r.ip && !!r.port && (await printerReachable(r.ip, Number(r.port))) : !!r.folder && !!(await fs.stat(r.folder).catch(() => null))?.isDirectory();
    reach.set(key, { ok: answer, at: now });
    return answer;
  }));
  return rows.filter((_, i) => ok[i]).map((r) => Number(r.id));
}

/** The desktop app's own runner (no agent, this PC's database): every queued scale send, beside printQueued. */
export async function runQueuedScaleJobs(db: Db): Promise<{ done: number; failed: number }> {
  const out = { done: 0, failed: 0 };
  const biz = await db.execute<{ business_id: number }>(sql`select distinct business_id from scale_devices where deleted_at is null and is_active and connection <> 'file'`);
  for (const b of biz) {
    const businessId = Number(b.business_id);
    // Setup D (one database for every shop): take only the sends of scales this PC reaches, like the printers
    const scaleIds = isDirectDesktop() ? await reachableScales(db, businessId) : undefined;
    const who = { businessId, locationId: null, scaleIds };
    const jobs = await db.transaction(async (tx) => { await queueAutoSends(tx, who); return claimScaleJobs(tx, who); });
    for (const j of jobs) {
      const r = await runScalePayload(j.payload);
      await db.transaction((tx) => ackScaleJob(tx, who, j.id, r.ok, r.error ?? null, r.reply ?? null));
      if (r.ok) out.done++; else out.failed++;
    }
  }
  return out;
}
