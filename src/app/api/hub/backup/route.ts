import { z } from "zod";
import { sign, verify } from "@/lib/auth/signing";
import { isDesktop } from "@/lib/runtime";

/**
 * docs/38 — the desktop shell and this PC's backups (job-runner secret, like /api/hub/sample).
 * GET ?last=<ms>: is a backup due now (set times, or once a day), and should one be made when the app closes?
 * POST { path, kind }: the shell made a backup file — record it and copy it to the places off this PC.
 * Not on setup D (the PC works on the business's own database; its provider keeps backups).
 */
export const dynamic = "force-dynamic";

async function allowed(req: Request) {
  if (!isDesktop() || process.env.DESKTOP_SETUP === "direct") return false;
  const secret = process.env.JOB_RUNNER_SECRET;
  const presented = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  return !!secret && !!presented && (await verify("cron", secret, await sign("cron", presented)));
}

export async function GET(req: Request) {
  if (!(await allowed(req))) return new Response("forbidden", { status: 403 });
  const { backupPlan, pcBusinessId } = await import("@/lib/services/pc-backup");
  const bid = await pcBusinessId();
  if (!bid) return Response.json({ due: false, onQuit: false }); // no business yet (first-run setup)
  const last = Number(new URL(req.url).searchParams.get("last"));
  return Response.json(await backupPlan(bid, Number.isFinite(last) && last > 0 ? new Date(last) : null));
}

const Made = z.object({ path: z.string().min(1), kind: z.enum(["daily", "manual", "quit", "restore"]) });

export async function POST(req: Request) {
  if (!(await allowed(req))) return new Response("forbidden", { status: 403 });
  const p = Made.safeParse(await req.json().catch(() => null));
  if (!p.success) return new Response("bad request", { status: 400 });
  const { pcBusinessId, recordBackupFile, runUploads } = await import("@/lib/services/pc-backup");
  const bid = await pcBusinessId();
  if (!bid) return Response.json({ ok: false });
  const r = await recordBackupFile(bid, p.data);
  // the copies go now, in the background (the shell doesn't wait for an upload); the cron tick retries what waits
  if (r.copies) void runUploads(bid).catch((e) => console.error("[pc-backup] upload:", e instanceof Error ? e.message : e));
  return Response.json({ ok: true, ...r });
}
