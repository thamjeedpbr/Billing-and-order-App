import { z } from "zod";
import { checkLicence } from "@/lib/services/licensing";
import { json } from "@/lib/licence/http";
import { isDesktop } from "@/lib/runtime";

/**
 * POST — the desktop app's company check (docs/39 §12): at every start, every hour while online and on Company › Sync
 * company details. Device token in Authorization: Bearer …; body { appVersion, lid } (the licence it holds). Returns a
 * new licence only when something changed in Super admin (or renewal is due), else licence: null.
 */
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  if (isDesktop()) return new Response("not found", { status: 404 });
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return Response.json({ ok: false, error: "Not registered" }, { status: 401 });
  const b = z.object({
    appVersion: z.string().trim().max(20).nullable().default(null),
    lid: z.number().int().positive().nullable().default(null),
  }).safeParse(await req.json().catch(() => ({})));
  return json(() => checkLicence(token, b.success ? b.data : { appVersion: null, lid: null }));
}
