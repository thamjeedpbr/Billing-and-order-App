import { sign, verify } from "@/lib/auth/signing";
import { getDb } from "@/lib/db/client";
import { isDesktop } from "@/lib/runtime";

/** POST — the desktop shell, once a minute on a shop PC: record how the PC is doing (docs/18 §7h, Settings › Shop PC › Health). */
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  if (!isDesktop()) return new Response("not found", { status: 404 });
  const secret = process.env.JOB_RUNNER_SECRET;
  const presented = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || !presented || !(await verify("cron", secret, await sign("cron", presented)))) return new Response("forbidden", { status: 403 });
  const { sampleHub } = await import("@/lib/desktop/hub");
  await sampleHub((await getDb()).$client);
  return Response.json({ ok: true });
}
