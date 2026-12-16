import { json } from "@/lib/licence/http";
import { isDesktop } from "@/lib/runtime";
import { becameCounter } from "@/lib/services/licensing";

/** POST — a PC asked to become a counter of the shop PC (docs/40 §5) says it sent everything and changes over now. Device token as Bearer. */
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  if (isDesktop()) return new Response("not found", { status: 404 });
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return Response.json({ ok: false, error: "Not registered" }, { status: 401 });
  return json(() => becameCounter(token));
}
