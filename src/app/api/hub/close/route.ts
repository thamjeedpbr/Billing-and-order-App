import { z } from "zod";
import { sign, verify } from "@/lib/auth/signing";
import { getDb } from "@/lib/db/client";
import { isDesktop } from "@/lib/runtime";
import { closeData, openData } from "@/lib/services/offline-move-state";

/**
 * POST { closed } — desktop only: this PC becomes a counter of the shop PC (docs/40 §5), so nothing more may be saved in
 * its own database, also not from a tablet on the Wi-Fi, while it sends the rest. Answers once every save begun before
 * has ended. Opened again when the change fails, and at every start (scripts/boot-schema.ts).
 */
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  if (!isDesktop() || process.env.DESKTOP_SETUP === "direct") return new Response("not found", { status: 404 });
  const secret = process.env.JOB_RUNNER_SECRET;
  const presented = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || !presented || !(await verify("cron", secret, await sign("cron", presented)))) return new Response("forbidden", { status: 403 });
  const b = z.object({ closed: z.boolean() }).safeParse(await req.json().catch(() => null));
  if (!b.success) return Response.json({ ok: false, error: "Bad request" }, { status: 400 });
  const sql = (await getDb()).$client;
  const [biz] = await sql<{ id: string }[]>`select id::text from businesses order by id limit 1`;
  if (!biz) return Response.json({ ok: true });
  if (!b.data.closed) { await openData(sql, Number(biz.id)); return Response.json({ ok: true }); }
  const xid = await closeData(sql, Number(biz.id));
  for (let n = 0; n < 75; n++) {
    const [r] = await sql<{ ok: boolean }[]>`select pg_snapshot_xmin(pg_current_snapshot()) >= ${xid}::xid8 as ok`;
    if (r?.ok) return Response.json({ ok: true });
    await new Promise((x) => setTimeout(x, 200));
  }
  await openData(sql, Number(biz.id));
  return Response.json({ ok: false, error: "Something is still being saved on this PC. Try again in a minute." });
}
