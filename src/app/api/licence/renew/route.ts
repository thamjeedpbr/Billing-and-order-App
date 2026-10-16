import { z } from "zod";
import { renewLicence } from "@/lib/services/licensing";
import { json } from "@/lib/licence/http";
import { isDesktop } from "@/lib/runtime";

/** POST — a registered PC renews its licence with its device token (Authorization: Bearer …), docs/19 §5. */
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  if (isDesktop()) return new Response("not found", { status: 404 });
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return Response.json({ ok: false, error: "Not registered" }, { status: 401 });
  const b = z.object({ appVersion: z.string().trim().max(20).nullable().default(null) }).safeParse(await req.json().catch(() => ({})));
  return json(() => renewLicence(token, { appVersion: b.success ? b.data.appVersion : null }));
}
