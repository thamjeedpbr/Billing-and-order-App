import { z } from "zod";
import { syncPull, syncReported } from "@/lib/services/sync";
import { pcCheckSchema } from "@/lib/sync/pc-check";
import { json } from "@/lib/licence/http";
import { isDesktop } from "@/lib/runtime";

/** POST — a registered PC downloads its business (Authorization: Bearer <device token>), docs/18 §B3b. */
export const dynamic = "force-dynamic";
const body = z.object({
  snap: z.object({ i: z.number().int().min(0), after: z.string().uuid() }).optional(),
  cursor: z.object({ x: z.string().regex(/^\d{1,20}$/), s: z.string().regex(/^\d{1,19}$/) }).optional(),
  // the business row again (a PC downloaded before its country travelled — lib/sync/client.ts REFRESH)
  // or the assets bought (downloaded before a PC knew their asset ledger)
  refresh: z.enum(["businesses", "assets", "depreciation", "repair_prices", "repair_issues", "repair_layouts", "shops", "links", "repair_refs", "shop_accounts", "qr_menu", "transfer_reasons", "repair_claims", "money_days"]).optional(),
  // the end of a run: what the PC still has to send, and whether it is the shop PC (docs/18 §0 "Changing setup")
  report: z.object({ pending: z.boolean(), hub: z.boolean(), detail: pcCheckSchema.optional() }).optional(),
});
export async function POST(req: Request) {
  if (isDesktop()) return new Response("not found", { status: 404 });
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return Response.json({ ok: false, error: "Not registered" }, { status: 401 });
  const b = body.safeParse(await req.json().catch(() => null));
  if (!b.success) return Response.json({ ok: false, error: "Bad request" }, { status: 400 });
  const report = b.data.report;
  if (report && !b.data.snap && !b.data.cursor && !b.data.refresh) return json(() => syncReported(token, report));
  return json(() => syncPull(token, b.data));
}
