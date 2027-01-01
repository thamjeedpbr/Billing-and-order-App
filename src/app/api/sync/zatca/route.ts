import { syncZatca } from "@/lib/services/zatca-remote";
import { zatcaUpBody } from "@/lib/sync/zatca-wire";
import { json } from "@/lib/licence/http";
import { isDesktop } from "@/lib/runtime";

/** POST — a registered PC sends its ZATCA records and takes the website's answers (Bearer <device token>), docs/36 §9. */
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  if (isDesktop()) return new Response("not found", { status: 404 });
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return Response.json({ ok: false, error: "Not registered" }, { status: 401 });
  const b = zatcaUpBody.safeParse(await req.json().catch(() => null));
  if (!b.success) return Response.json({ ok: false, error: "Bad request" }, { status: 400 });
  return json(() => syncZatca(token, b.data));
}
