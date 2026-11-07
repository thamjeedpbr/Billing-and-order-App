import { z } from "zod";
import { checkLoginForPc } from "@/lib/services/licensing";
import { clientIp, json, recordFailure, tooManyFailures } from "@/lib/licence/http";
import { isDesktop } from "@/lib/runtime";

/**
 * POST — a PC (cloud sync, or setup D) checks a website user's password at that user's first sign-in there (docs/18 §8).
 * Only a registered PC may ask (Authorization: Bearer <device token>), and only about its own business's logins —
 * never an open password check for every account on the platform.
 */
export const dynamic = "force-dynamic";
const body = z.object({ email: z.string().trim().email(), password: z.string().min(1).max(200) });
export async function POST(req: Request) {
  if (isDesktop()) return new Response("not found", { status: 404 });
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return Response.json({ ok: false, error: "Not registered" }, { status: 401 });
  const ip = clientIp(req);
  if (await tooManyFailures(ip)) return Response.json({ ok: false, error: "Too many failed attempts — try again in 15 minutes" }, { status: 429 });
  const b = body.safeParse(await req.json().catch(() => null));
  if (!b.success) return Response.json({ ok: false, error: "Wrong email or password" }, { status: 400 });
  return json(() => checkLoginForPc(token, b.data.email, b.data.password), () => recordFailure(ip, "pc_login"));
}
