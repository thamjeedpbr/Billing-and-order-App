import "server-only";
import { sql } from "drizzle-orm";
import { createClient } from "@supabase/supabase-js";
import { getControlDb } from "@/lib/db/client";
import { withBusiness } from "@/lib/db/tenant";
import { mailConfigured, sendMail } from "@/lib/mail/send";
import { resetMail } from "@/lib/mail/templates";
import { companyLinkOrigin } from "@/lib/company-origin";
import { appUrl } from "./mail-notices";

/**
 * docs/12 §6a — "Forgot password?" on the website: a one-time recovery link made with Supabase Auth's admin API and
 * sent through the platform's own email (Super admin › Integrations), not Supabase's built-in mailer (a few an hour).
 * The answer never says whether the email has a login. One link a minute per login.
 */
export const RESET_MINUTES = 60;

export async function requestPasswordReset(rawEmail: string): Promise<"sent" | "not_configured"> {
  const email = rawEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "sent";
  if (!(await mailConfigured())) return "not_configured";
  const control = await withBusiness(null, () => getControlDb());
  const [login] = await control.execute<{ id: string; recent: boolean; name: string | null; businessId: string | null }>(sql`
    select a.id::text, coalesce(a.recovery_sent_at > now() - interval '60 seconds', false) as recent,
           (select u.first_name from users u where u.auth_user_id = a.id limit 1) as name,
           (select d.business_id from login_directory d where d.auth_user_id = a.id) as "businessId"
    from auth.users a where lower(a.email) = ${email} and a.deleted_at is null limit 1`);
  if (!login || login.recent) return "sent";
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await sb.auth.admin.generateLink({ type: "recovery", email });
  const token = data?.properties?.hashed_token;
  if (error || !token) { console.error("[password reset] generateLink:", error?.message ?? "no token"); return "sent"; }
  await control.execute(sql`update auth.users set recovery_sent_at = now() where id = ${login.id}::uuid`).catch(() => {});
  // the company's own address when it has one: its login page is there (docs/45)
  const site = (login.businessId == null ? null : await companyLinkOrigin(Number(login.businessId))) ?? appUrl();
  const r = await sendMail(resetMail({ to: email, name: login.name, url: `${site}/reset-password?token_hash=${encodeURIComponent(token)}&type=recovery`, minutes: RESET_MINUTES }));
  if (!r.ok) {
    console.error("[password reset] mail:", r.reason, r.error ?? "");
    if (r.reason === "not_configured") return "not_configured";
  }
  return "sent";
}
