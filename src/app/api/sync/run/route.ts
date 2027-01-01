import { z } from "zod";
import { sign, verify } from "@/lib/auth/signing";
import { getDb } from "@/lib/db/client";
import { isDesktop } from "@/lib/runtime";
import { notifyScreens } from "@/lib/live";
import { rememberDeviceToken, runSync } from "@/lib/sync/client";

/**
 * POST — desktop only: one sync run against the website (docs/18 §B3b). Called by the desktop shell (Electron main)
 * with the job secret, the website address and this PC's device token — the token stays with the shell and is never
 * stored by the app server. One run at a time.
 */
export const dynamic = "force-dynamic";
let running = false;
const body = z.object({ appUrl: z.string().url().refine((u) => /^https?:/.test(u)), token: z.string().regex(/^[A-Za-z0-9_-]{40,60}$/), budgetMs: z.number().int().min(1000).max(300_000).optional() });
export async function POST(req: Request) {
  if (!isDesktop()) return new Response("not found", { status: 404 });
  const secret = process.env.JOB_RUNNER_SECRET;
  const presented = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || !presented || !(await verify("cron", secret, await sign("cron", presented)))) return new Response("forbidden", { status: 403 });
  const b = body.safeParse(await req.json().catch(() => null));
  if (!b.success) return Response.json({ ok: false, error: "Bad request" }, { status: 400 });
  if (running) return Response.json({ ok: true, busy: true });
  running = true;
  rememberDeviceToken(b.data.token); // for the first-sign-in password check (lib/desktop/login.ts)
  try {
    const sql = (await getDb()).$client, r = await runSync(sql, b.data);
    // an order that came down rings now, not at the screens' next look (docs/41 §7)
    if (r.pulled && r.phase === "synced") for (const x of await sql<{ id: number }[]>`select id from businesses`) await notifyScreens(Number(x.id), ["orders", "repairs"]);
    return Response.json(r);
  }
  finally { running = false; }
}
