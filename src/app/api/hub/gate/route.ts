import { z } from "zod";
import { sign, verify } from "@/lib/auth/signing";
import { getDb } from "@/lib/db/client";
import { isDesktop } from "@/lib/runtime";

/**
 * POST — the shop PC's proxy asks: may this device's request go on? (docs/18 §7h, lib/desktop/hub-gate.ts). Only the
 * proxy calls it (from this PC, with the job secret); the answer is cached there for a few seconds.
 */
export const dynamic = "force-dynamic";
const cred = z.object({ key: z.string().max(40), secret: z.string().max(64), via: z.enum(["desktop", "android", "cookie"]), name: z.string().max(60).nullable(),
  kind: z.enum(["pc", "tablet", "browser"]), app: z.string().max(20).nullable() });
const body = z.object({ ip: z.string().max(64), cred: cred.nullable(), ua: z.string().max(300).nullable(), session: z.string().max(400).nullable() });

export async function POST(req: Request) {
  if (!isDesktop()) return new Response("not found", { status: 404 });
  const secret = process.env.JOB_RUNNER_SECRET;
  const presented = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || !presented || !(await verify("cron", secret, await sign("cron", presented)))) return new Response("forbidden", { status: 403 });
  const b = body.safeParse(await req.json().catch(() => null));
  if (!b.success) return Response.json({ status: "active" });
  const { readSessionToken } = await import("@/lib/desktop/local-auth");
  const { gateDevice } = await import("@/lib/desktop/hub");
  const authUserId = await readSessionToken(b.data.session).catch(() => null);
  return Response.json(await gateDevice((await getDb()).$client, { ip: b.data.ip, cred: b.data.cred, ua: b.data.ua, authUserId }));
}
