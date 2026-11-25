import "server-only";
import { platformSettings } from "@/lib/platform-settings";

/**
 * docs/12 §6a — the platform's outgoing email: welcome mails, plan reminders, password resets. Configured in
 * Super admin › Integrations › Email (or the server's MAIL_* variables). One provider at a time; adding one is an entry
 * in PROVIDERS (an HTTP API: the app also runs where raw SMTP sockets aren't available).
 */
export type Mail = { to: string; toName?: string | null; subject: string; html: string; text: string };
export type MailResult = { ok: true; messageId: string | null } | { ok: false; reason: "not_configured" | "rejected" | "network"; error?: string };
type Config = { apiKey: string; fromEmail: string; fromName: string; replyTo: string | null };

const PROVIDERS: Record<string, { label: string; send: (c: Config, m: Mail) => Promise<MailResult> }> = {
  brevo: {
    label: "Brevo",
    send: async (c, m) => {
      const res = await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: { "api-key": c.apiKey, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          sender: { email: c.fromEmail, name: c.fromName }, to: [{ email: m.to, ...(m.toName ? { name: m.toName } : {}) }],
          ...(c.replyTo ? { replyTo: { email: c.replyTo } } : {}), subject: m.subject, htmlContent: m.html, textContent: m.text,
        }),
        signal: AbortSignal.timeout(20_000),
      });
      const body = (await res.json().catch(() => ({}))) as { messageId?: string; message?: string; code?: string };
      if (res.ok) return { ok: true, messageId: body.messageId ?? null };
      return { ok: false, reason: "rejected", error: `${res.status} ${body.code ?? ""} ${body.message ?? ""}`.trim() };
    },
  },
};
export const MAIL_PROVIDERS = Object.entries(PROVIDERS).map(([key, p]) => ({ key, label: p.label }));
export const isMailProvider = (k: string) => k in PROVIDERS;

export async function mailConfigured(): Promise<boolean> {
  const c = await platformSettings(["mail.provider", "mail.api_key", "mail.from_email"]);
  return !!(c["mail.provider"] && PROVIDERS[c["mail.provider"]] && c["mail.api_key"] && c["mail.from_email"]);
}

/** Send one email. Never throws: the caller decides whether a failure matters (a job retries, a page says so). */
export async function sendMail(m: Mail): Promise<MailResult> {
  const c = await platformSettings(["mail.provider", "mail.api_key", "mail.from_email", "mail.from_name", "mail.reply_to"]);
  const provider = PROVIDERS[c["mail.provider"] ?? ""];
  if (!provider || !c["mail.api_key"] || !c["mail.from_email"]) return { ok: false, reason: "not_configured" };
  try {
    return await provider.send({ apiKey: c["mail.api_key"], fromEmail: c["mail.from_email"], fromName: c["mail.from_name"] ?? "Quikpair", replyTo: c["mail.reply_to"] }, m);
  } catch (e) {
    return { ok: false, reason: "network", error: e instanceof Error ? e.message : String(e) };
  }
}

/** For the mail_send job: a failure throws, so the queue retries it with back-off. */
export async function mailSendJob(job: { payload: unknown }) {
  const m = job.payload as Mail;
  const r = await sendMail(m);
  if (!r.ok) throw new Error(r.reason === "not_configured" ? "Email is not set up (Super admin › Integrations)" : `${r.reason}: ${r.error ?? ""}`);
  return { done: true as const, result: { messageId: r.messageId, to: m.to } };
}
