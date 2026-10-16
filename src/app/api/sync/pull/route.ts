import { z } from "zod";
import { syncPull } from "@/lib/services/sync";
import { json } from "@/lib/licence/http";
import { isDesktop } from "@/lib/runtime";

/** POST — a registered PC downloads its business (Authorization: Bearer <device token>), docs/18 §B3b. */
export const dynamic = "force-dynamic";
const body = z.object({
  snap: z.object({ i: z.number().int().min(0), after: z.string().uuid() }).optional(),
  cursor: z.object({ x: z.string().regex(/^\d{1,20}$/), s: z.string().regex(/^\d{1,19}$/) }).optional(),
});
export async function POST(req: Request) {
  if (isDesktop()) return new Response("not found", { status: 404 });
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return Response.json({ ok: false, error: "Not registered" }, { status: 401 });
  const b = body.safeParse(await req.json().catch(() => null));
  if (!b.success) return Response.json({ ok: false, error: "Bad request" }, { status: 400 });
  return json(() => syncPull(token, b.data));
}
