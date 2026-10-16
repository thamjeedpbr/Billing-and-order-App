import { z } from "zod";
import { checkLoginForPc } from "@/lib/services/licensing";
import { clientIp, json, recordFailure, tooManyFailures } from "@/lib/licence/http";
import { isDesktop } from "@/lib/runtime";

/** POST — a PC with cloud sync checks a website user's password at that user's first sign-in there (docs/18 §8). */
export const dynamic = "force-dynamic";
const body = z.object({ email: z.string().trim().email(), password: z.string().min(1).max(200) });
export async function POST(req: Request) {
  if (isDesktop()) return new Response("not found", { status: 404 });
  const ip = clientIp(req);
  if (await tooManyFailures(ip)) return Response.json({ ok: false, error: "Too many failed attempts — try again in 15 minutes" }, { status: 429 });
  const b = body.safeParse(await req.json().catch(() => null));
  if (!b.success) return Response.json({ ok: false, error: "Wrong email or password" }, { status: 400 });
  return json(() => checkLoginForPc(b.data.email, b.data.password), () => recordFailure(ip, "pc_login"));
}
