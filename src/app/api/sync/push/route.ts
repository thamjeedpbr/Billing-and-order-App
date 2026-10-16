import { z } from "zod";
import { syncPush } from "@/lib/services/sync";
import { json } from "@/lib/licence/http";
import { isDesktop } from "@/lib/runtime";

/** POST — a registered PC uploads what it made (Authorization: Bearer <device token>), docs/18 §B3b. */
export const dynamic = "force-dynamic";
const change = z.object({ t: z.string().regex(/^[a-z_]{1,63}$/), u: z.string().uuid(), r: z.record(z.string(), z.unknown()).optional(), d: z.literal(true).optional() });
const body = z.object({ changes: z.array(change).max(300) });
export async function POST(req: Request) {
  if (isDesktop()) return new Response("not found", { status: 404 });
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return Response.json({ ok: false, error: "Not registered" }, { status: 401 });
  const b = body.safeParse(await req.json().catch(() => null));
  if (!b.success) return Response.json({ ok: false, error: "Bad request" }, { status: 400 });
  return json(() => syncPush(token, b.data.changes));
}
