import { sign, verify } from "@/lib/auth/signing";
import { getDb } from "@/lib/db/client";
import { isDesktop } from "@/lib/runtime";
import { printQueued } from "@/lib/print/run";
import { runQueuedScaleJobs } from "@/lib/scales/run";

/** POST — desktop only: print what is queued for this PC's network printers, and do its scale sends (docs/35) (the shell calls it every 2 s). */
export const dynamic = "force-dynamic";
let running = false;
export async function POST(req: Request) {
  if (!isDesktop()) return new Response("not found", { status: 404 });
  const secret = process.env.JOB_RUNNER_SECRET;
  const presented = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || !presented || !(await verify("cron", secret, await sign("cron", presented)))) return new Response("forbidden", { status: 403 });
  if (running) return Response.json({ ok: true, busy: true });
  running = true;
  try {
    const db = await getDb();
    const printed = await printQueued(db);
    const scales = await runQueuedScaleJobs(db).catch((e) => { console.error(e); return { done: 0, failed: 0 }; });
    return Response.json({ ok: true, ...printed, scales });
  }
  finally { running = false; }
}
