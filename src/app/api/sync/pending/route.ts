import { sign, verify } from "@/lib/auth/signing";
import { getDb } from "@/lib/db/client";
import { isDesktop } from "@/lib/runtime";
import { pendingLocal } from "@/lib/sync/client";

/**
 * GET — desktop only: does this PC have changes not yet sent to the website? The desktop shell asks every few seconds
 * (a local question, no internet involved) and runs a sync as soon as the answer is yes (near-instant sync, docs/18 §7c).
 */
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  if (!isDesktop()) return new Response("not found", { status: 404 });
  const secret = process.env.JOB_RUNNER_SECRET;
  const presented = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || !presented || !(await verify("cron", secret, await sign("cron", presented)))) return new Response("forbidden", { status: 403 });
  return Response.json({ pending: await pendingLocal((await getDb()).$client) });
}
