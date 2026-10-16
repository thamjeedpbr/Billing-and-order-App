import { z } from "zod";
import { activateWithKey, activateWithLogin } from "@/lib/services/licensing";
import { clientIp, json, recordFailure, tooManyFailures } from "@/lib/licence/http";
import { isDesktop } from "@/lib/runtime";

/** POST — the desktop app activates a PC (docs/19 §4): by the admin's sign-in or an activation key. */
export const dynamic = "force-dynamic";
const pc = { machineHash: z.string().regex(/^[0-9a-f]{64}$/), name: z.string().trim().max(80).nullable().default(null), platform: z.string().trim().max(20).nullable().default(null), appVersion: z.string().trim().max(20).nullable().default(null) };
const body = z.discriminatedUnion("method", [
  z.object({ method: z.literal("login"), email: z.string().trim().email(), password: z.string().min(1), ...pc }),
  z.object({ method: z.literal("key"), key: z.string().trim().min(10).max(40), ...pc }),
]);

export async function POST(req: Request) {
  if (isDesktop()) return new Response("not found", { status: 404 });
  const ip = clientIp(req);
  if (await tooManyFailures(ip)) return Response.json({ ok: false, error: "Too many failed attempts — try again in 15 minutes" }, { status: 429 });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ ok: false, error: "Fill in every field" }, { status: 400 });
  const p = parsed.data;
  const info = { machineHash: p.machineHash, name: p.name, platform: p.platform, appVersion: p.appVersion };
  return json(() => (p.method === "login" ? activateWithLogin(p.email, p.password, info) : activateWithKey(p.key, info)), () => recordFailure(ip, p.method));
}
