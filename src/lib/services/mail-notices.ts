import "server-only";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { getControlDb, getDb } from "@/lib/db/client";
import { withBusiness } from "@/lib/db/tenant";
import * as s from "@/lib/db/schema";
import { enqueue } from "@/lib/jobs/queue";
import { expiryMail, welcomeMail } from "@/lib/mail/templates";
import { fmtDate } from "@/lib/format";

/**
 * docs/12 §6a — the platform's emails to a business: a welcome when it is created, and plan reminders before it ends.
 * Both go through the mail_send job (retried with back-off), so a provider hiccup never loses one or blocks a request.
 */
export const REMINDER_DAYS = [30, 15, 7, 5, 3, 2, 1, 0] as const;
/** The reminder step for `left` days to go: the nearest step at or above it; null outside 0–30. */
export const reminderStep = (left: number): number | null => (left < 0 || left > REMINDER_DAYS[0] ? null : [...REMINDER_DAYS].reverse().find((d) => d >= left)!);
/** Whole days from one calendar day to another (YYYY-MM-DD). */
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export const appUrl = () => (process.env.APP_URL ?? "https://erp.quikpair.com").replace(/\/+$/, "");

/** The business's admins (owner role) with an email — from wherever its data lives; else its logins. */
export async function ownerContacts(businessId: number): Promise<Array<{ email: string; name: string }>> {
  try {
    const rows = await withBusiness(businessId, async () => (await getDb()).execute<{ email: string; name: string }>(sql`
      select distinct u.email, trim(u.first_name || ' ' || coalesce(u.last_name, '')) as name from users u
      where u.business_id = ${businessId} and u.deleted_at is null and u.is_active and u.email is not null and not u.is_super_admin
        and exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id and r.is_system)`));
    if (rows.length) return [...rows];
  } catch { /* its database is offline or being set up: fall back to the logins the control database knows */ }
  const control = await getControlDb();
  const rows = await control.execute<{ email: string }>(sql`
    select a.email from login_directory d join auth.users a on a.id = d.auth_user_id where d.business_id = ${businessId} and a.email is not null`);
  return [...rows].map((r) => ({ email: r.email, name: "there" }));
}

/** Queue the welcome mail for a new business (Super admin › New business). */
export async function queueWelcome(o: { businessId: number; ownerEmail: string; ownerName: string; businessName: string; planName: string | null; trialEnds: Date | null; timeZone: string }) {
  const mail = welcomeMail({ to: o.ownerEmail, ownerName: o.ownerName, businessName: o.businessName, loginUrl: `${appUrl()}/login`, planName: o.planName, trialEnds: o.trialEnds ? fmtDate(o.trialEnds, o.timeZone) : null });
  await withBusiness(null, () => enqueue("mail_send", mail, { idempotencyKey: `welcome:${o.businessId}:${o.ownerEmail}` }));
}

const dayIn = (d: Date, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/**
 * Daily (control database): every trial / active subscription that ends within 30 days gets the reminder for the
 * nearest step at or above its days left — 30, 15, 7, 5, 3, 2, 1, 0 — once per step and per end date (the job's
 * idempotency key). A missed day catches up with the next step; a renewal moves the end date, so the steps start over.
 */
export async function subscriptionReminders(now = new Date()) {
  const control = await getControlDb();
  const subs = await control.select({ sub: s.subscriptions, plan: s.plans, biz: { id: s.businesses.id, name: s.businesses.name, timeZone: s.businesses.timeZone, isActive: s.businesses.isActive } })
    .from(s.subscriptions).innerJoin(s.plans, eq(s.plans.id, s.subscriptions.planId)).innerJoin(s.businesses, eq(s.businesses.id, s.subscriptions.businessId))
    .where(and(inArray(s.subscriptions.status, ["trial", "active"]), isNotNull(s.subscriptions.periodEnd)));
  let queued = 0;
  for (const { sub, plan, biz } of subs) {
    if (!biz.isActive || !sub.periodEnd) continue;
    const tz = biz.timeZone || "Asia/Kolkata";
    const endDay = dayIn(sub.periodEnd, tz);
    const left = daysBetween(dayIn(now, tz), endDay);
    const step = reminderStep(left);
    if (step == null) continue;
    // one mail per business, step and end date, even with several admins
    const [seen] = await control.execute<{ n: number }>(sql`select count(*)::int as n from jobs where idempotency_key like ${`expiry:${sub.id}:${endDay}:${step}:%`}`);
    if (Number(seen?.n ?? 0) > 0) continue;
    for (const c of await ownerContacts(biz.id)) {
      const mail = expiryMail({ to: c.email, ownerName: c.name, businessName: biz.name, planName: plan.name, daysLeft: left, endsOn: fmtDate(sub.periodEnd, tz), trial: sub.status === "trial", url: `${appUrl()}/login` });
      await withBusiness(null, () => enqueue("mail_send", mail, { businessId: biz.id, idempotencyKey: `expiry:${sub.id}:${endDay}:${step}:${c.email}` }));
      queued++;
    }
  }
  return { checked: subs.length, queued };
}
