import { and, eq, inArray } from "drizzle-orm";
import { getControlDb, schema as s } from "@/lib/db/client";
import { withBusiness } from "@/lib/db/tenant";
import { isDesktop } from "@/lib/runtime";
import { failedReasonOf } from "@/lib/store/otp-sender";
import { platformSettings } from "@/lib/platform-settings";

/**
 * docs/27 §6a — Meta's webhook for the platform WhatsApp number that sends sign-in codes. Only delivery statuses
 * matter: a code WhatsApp couldn't deliver is marked failed, so the next /auth/verify (or a new /auth/otp) answers
 * NOT_ON_WHATSAPP instead of leaving the customer waiting. Website only.
 *   GET  — Meta's subscription check: hub.verify_token must equal the verify token.
 *   POST — signed with the app secret (X-Hub-Signature-256 = HMAC-SHA256 of the raw body).
 * Both from Super admin › Integrations, else WHATSAPP_VERIFY_TOKEN / WHATSAPP_APP_SECRET (docs/27 §7e).
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (isDesktop()) return new Response("Not found", { status: 404 });
  const u = new URL(req.url);
  const want = (await platformSettings(["whatsapp_webhook.verify_token"]))["whatsapp_webhook.verify_token"];
  if (!want || u.searchParams.get("hub.mode") !== "subscribe" || u.searchParams.get("hub.verify_token") !== want) return new Response("forbidden", { status: 403 });
  return new Response(u.searchParams.get("hub.challenge") ?? "", { status: 200, headers: { "content-type": "text/plain" } });
}

async function validSignature(raw: string, header: string | null): Promise<boolean> {
  const secret = (await platformSettings(["whatsapp_webhook.app_secret"]))["whatsapp_webhook.app_secret"];
  if (!secret || !header?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)));
  const hex = Array.from(mac, (x) => x.toString(16).padStart(2, "0")).join("");
  const got = header.slice(7).toLowerCase();
  if (got.length !== hex.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

type Status = { id?: string; status?: string; errors?: Array<{ code?: number; title?: string }> };

export async function POST(req: Request) {
  if (isDesktop()) return new Response("Not found", { status: 404 });
  const raw = await req.text();
  if (raw.length > 512 * 1024 || !(await validSignature(raw, req.headers.get("x-hub-signature-256")))) return new Response("forbidden", { status: 403 });
  let body: { entry?: Array<{ changes?: Array<{ value?: { statuses?: Status[] } }> }> };
  try { body = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }
  const failed = (body.entry ?? []).flatMap((e) => e.changes ?? []).flatMap((c) => c.value?.statuses ?? []).filter((x) => x.status === "failed" && x.id);
  if (failed.length) {
    await withBusiness(null, async () => {
      const db = await getControlDb();
      const r = s.ecomOtpRequests;
      for (const f of failed.slice(0, 100)) {
        await db.update(r).set({ status: "failed", failedReason: failedReasonOf(f.errors) }).where(and(eq(r.waMessageId, f.id!), inArray(r.status, ["sent"])));
      }
    });
  }
  // always 200 for a signed call, or Meta keeps retrying
  return new Response("ok", { status: 200 });
}
