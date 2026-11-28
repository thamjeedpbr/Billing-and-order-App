import { withBusiness } from "@/lib/db/tenant";
import { isDesktop } from "@/lib/runtime";
import { channelByPublicId, driverOf, webhookSecretOf } from "@/lib/whatsapp/channels";
import { ingestEvents } from "@/lib/services/whatsapp-inbox";

/**
 * docs/31 §B2 — one webhook URL per connected number: `/api/whatsapp/hook/<public id>` (Super admin › business ›
 * WhatsApp shows it). The id finds the channel in the control DB, which names the business; the event is then recorded
 * in that business's database. Signed by the provider (Quikpair `X-QuikPair-Signature`, Meta `X-Hub-Signature-256`).
 *   GET  — Meta's subscription check (hub.verify_token = the channel's verify token).
 *   POST — events. 200 for every signed call understood (or the provider retries); 5xx only when recording failed.
 * Media downloads run later in the `whatsapp_media` job, so the answer is quick. Website only.
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (isDesktop()) return new Response("Not found", { status: 404 });
  const ch = await channelByPublicId((await params).id);
  const u = new URL(req.url);
  if (!ch || ch.provider !== "meta" || !ch.verifyToken || u.searchParams.get("hub.mode") !== "subscribe" || u.searchParams.get("hub.verify_token") !== ch.verifyToken) {
    return new Response("forbidden", { status: 403 });
  }
  return new Response(u.searchParams.get("hub.challenge") ?? "", { status: 200, headers: { "content-type": "text/plain" } });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (isDesktop()) return new Response("Not found", { status: 404 });
  const ch = await channelByPublicId((await params).id);
  if (!ch) return new Response("not found", { status: 404 });
  const raw = await req.text();
  if (raw.length > 1024 * 1024) return new Response("too large", { status: 413 });
  const driver = await driverOf(ch);
  if (!(await driver.verifyWebhook(req.headers, raw, await webhookSecretOf(ch)))) return new Response("forbidden", { status: 403 });
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }
  const items = driver.parseWebhook(body);
  try {
    await withBusiness(ch.businessId, () => ingestEvents(ch, items));
  } catch (e) {
    console.error("whatsapp webhook", { businessId: ch.businessId, channel: ch.id, error: e instanceof Error ? e.message : String(e) });
    return new Response("retry", { status: 500 });
  }
  return new Response("ok", { status: 200 });
}
