import "server-only";
import { sendTemplate } from "@/lib/services/whatsapp";

/**
 * docs/27 §6a — the sign-in code on WhatsApp, from the platform's own WhatsApp Business number (one Meta account, one
 * approved template in the Authentication category: "<code> is your verification code" with the copy-code button).
 * Credentials are Worker secrets, read per call (never at module scope, never in a business database or on a PC):
 *   WHATSAPP_OTP_PHONE_NUMBER_ID, WHATSAPP_OTP_TOKEN (permanent system-user token),
 *   WHATSAPP_OTP_TEMPLATE (default "verification_code"), WHATSAPP_OTP_LANGUAGE (default "en").
 * An SMS fallback can go behind this same function later.
 */

export type OtpSend = { ok: true; messageId: string | null } | { ok: false; reason: "not_configured" | "not_on_whatsapp" | "error"; error?: string };

export function otpSenderConfigured(): boolean {
  return !!(process.env.WHATSAPP_OTP_PHONE_NUMBER_ID && process.env.WHATSAPP_OTP_TOKEN);
}

/** Meta's error codes that mean the number can't get WhatsApp messages. */
const NOT_ON_WHATSAPP = [131026, 1013];

export async function sendOtpOnWhatsapp(phoneE164: string, code: string): Promise<OtpSend> {
  const phoneNumberId = process.env.WHATSAPP_OTP_PHONE_NUMBER_ID, token = process.env.WHATSAPP_OTP_TOKEN;
  if (!phoneNumberId || !token) return { ok: false, reason: "not_configured" };
  const r = await sendTemplate({
    phoneNumberId, token, to: phoneE164.replace(/^\+/, ""), params: [],
    template: process.env.WHATSAPP_OTP_TEMPLATE || "verification_code", language: process.env.WHATSAPP_OTP_LANGUAGE || "en",
    // an authentication template takes the code twice: in the body and in its copy-code (url) button
    components: [
      { type: "body", parameters: [{ type: "text", text: code }] },
      { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] },
    ],
  });
  if (r.ok) return { ok: true, messageId: r.messageId };
  const m = r.error.match(/\(code (\d+)\)$/);
  if (m && NOT_ON_WHATSAPP.includes(Number(m[1]))) return { ok: false, reason: "not_on_whatsapp", error: r.error };
  return { ok: false, reason: "error", error: r.error };
}

/** Meta's delivery status → why a code failed (the webhook, app/api/store/whatsapp/webhook). */
export function failedReasonOf(errors: Array<{ code?: number; title?: string }> | undefined): string {
  const e = errors?.[0];
  if (e?.code && NOT_ON_WHATSAPP.includes(e.code)) return "not_on_whatsapp";
  return `whatsapp:${e?.code ?? "?"}${e?.title ? ` ${e.title}` : ""}`.slice(0, 200);
}
