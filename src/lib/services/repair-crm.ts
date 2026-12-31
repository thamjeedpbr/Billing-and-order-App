import "server-only";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { localDay } from "@/lib/dates";
import { logEvent } from "@/lib/db/log";
import type { Tx } from "./stock";
import { requestFeedbackTx } from "./feedback";
import { feedbackSettings, GOOGLE_ASK_NOTE, needsFollowUp } from "./feedback-config";
import { repairScope, repairScopeSql } from "./repair";

/**
 * Repair CRM (modules/repair.md "Repair CRM"): every delivered job and how far its feedback is. It keeps nothing of its
 * own: one `feedback` row per job (made when the customer is first messaged or called) and its `feedback_follow_ups`
 * log, the same records Feedback shows. Jobs are the ones the user may see (`repairScopeSql`); refurbish jobs and
 * walk-in customers are left out, there is nobody to call.
 */
export const CRM_TABS = ["contact", "waiting", "callback", "done", "all"] as const;
export type CrmTab = (typeof CRM_TABS)[number];
export type CrmState = Exclude<CrmTab, "all">;
export const CRM_PAGE = 50;
export const CRM_DAYS = 30;
/** the CRM needs the Feedback module, "call back" and some view of the repair jobs */
export const canCrm = (session: Session) => can(session, "feedback.follow_up") && repairScope(session) !== "none";

const STATE = sql`case when f.follow_up = 'open' then 'callback' when f.submitted_at is not null or f.follow_up = 'closed' then 'done' when f.channel is not null then 'waiting' else 'contact' end`;
const FROM = sql`from repair_jobs j join contacts c on c.id = j.contact_id left join users u on u.id = j.technician_id
  left join feedback f on f.business_id = j.business_id and f.source = 'repair' and f.source_id = j.id`;
const mine = (session: Session) => sql`${repairScopeSql(session)} and j.status = 'delivered' and j.delivered_at is not null and not j.is_internal and not coalesce(c.is_default, false)`;
const COLS = sql`j.id::int as id, j.job_no as "jobNo", j.brand, j.model, j.device_type as "deviceType", j.problems, j.delivered_at::text as "deliveredAt",
  c.display_name as customer, c.mobile, coalesce(c.whatsapp_opt_out, false) as "optOut", nullif(trim(concat_ws(' ', u.first_name, u.last_name)), '') as technician,
  ${STATE} as state, f.id::int as "feedbackId", f.rating::int as rating, f.comment, f.follow_up_due::text as due, f.submitted_at is not null as answered`;

export type CrmRow = { id: number; jobNo: string; brand: string | null; model: string | null; deviceType: string; problems: string[]; deliveredAt: string; customer: string; mobile: string | null; optOut: boolean; technician: string | null;
  state: CrmState; feedbackId: number | null; rating: number | null; comment: string | null; due: string | null; answered: boolean; lastAt: string | null; lastKind: string | null; lastNote: string | null };
export type CrmFilter = { tab: CrmTab; q: string; /** user id · me · none */ tech: string; from: string | null; to: string | null };

export function cleanCrmFilter(raw: Record<string, unknown>): CrmFilter {
  const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const tech = typeof raw.tech === "string" && /^(me|none|[1-9]\d{0,8})$/.test(raw.tech) ? raw.tech : "";
  return { tab: (CRM_TABS as readonly string[]).includes(String(raw.tab)) ? (raw.tab as CrmTab) : "contact", q: typeof raw.q === "string" ? raw.q.trim().slice(0, 80) : "",
    tech, from: day(raw.from), to: day(raw.to) };
}

/** Delivered jobs with a count per tab. Without dates: the last 30 days, and every open call back however old. */
export async function listCrm(session: Session, f: CrmFilter, page = 1) {
  const db = await getDb();
  const tz = session.business!.timeZone || "Asia/Kolkata", today = localDay(new Date(), tz);
  const at = sql`(j.delivered_at at time zone ${tz})::date`;
  const range = f.from || f.to ? sql`${f.from ? sql`and ${at} >= ${f.from}::date` : sql``} ${f.to ? sql`and ${at} <= ${f.to}::date` : sql``}`
    : sql`and (${at} >= ${today}::date - ${CRM_DAYS}::int or f.follow_up = 'open')`;
  const like = `%${f.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  const where = sql`${mine(session)} ${range} ${f.tech === "none" ? sql`and j.technician_id is null` : f.tech ? sql`and j.technician_id = ${f.tech === "me" ? session.user.id : Number(f.tech)}` : sql``}
    ${f.q ? sql`and (c.display_name ilike ${like} or c.mobile ilike ${like} or j.job_no ilike ${like} or concat_ws(' ', j.brand, j.model) ilike ${like})` : sql``}`;
  const [k] = await db.execute<Record<CrmTab, number>>(sql`select count(*)::int as "all", ${sql.join((["contact", "waiting", "callback", "done"] as const).map((t) => sql`count(*) filter (where ${STATE} = ${t})::int as ${sql.raw(t)}`), sql`, `)} ${FROM} where ${where}`);
  const rows = await db.execute<CrmRow>(sql`select ${COLS}, coalesce(h.at, case when f.channel is not null then f.requested_at end)::text as "lastAt",
      coalesce(h.kind, case when f.channel is not null then 'whatsapp' end) as "lastKind", h.note as "lastNote"
    ${FROM} left join lateral (select x.at, x.kind, x.note from feedback_follow_ups x where x.feedback_id = f.id and x.kind in ('call', 'whatsapp', 'note') order by x.at desc, x.id desc limit 1) h on true
    where ${where} ${f.tab === "all" ? sql`` : sql`and ${STATE} = ${f.tab}`}
    order by ${f.tab === "callback" ? sql`f.follow_up_due nulls last,` : sql``} j.delivered_at desc, j.id desc limit ${CRM_PAGE} offset ${(Math.max(1, page) - 1) * CRM_PAGE}`);
  const counts = k ?? { all: 0, contact: 0, waiting: 0, callback: 0, done: 0 };
  return { rows: [...rows], counts, today, pages: Math.max(1, Math.ceil(Number(counts[f.tab]) / CRM_PAGE)) };
}

export type CrmJob = Omit<CrmRow, "lastAt" | "lastKind" | "lastNote"> & { history: Array<{ id: number; kind: string; note: string | null; nextAt: string | null; by: string | null; at: string }> };
/** One delivered job for the side panel, or null when it is not this user's to see. */
export async function crmJob(session: Session, id: number): Promise<CrmJob | null> {
  const db = await getDb();
  const [r] = await db.execute<Omit<CrmJob, "history">>(sql`select ${COLS} ${FROM} where ${mine(session)} and j.id = ${id}`);
  if (!r) return null;
  const history = r.feedbackId == null ? [] : await db.execute<CrmJob["history"][number]>(sql`select h.id::int as id, h.kind, h.note, h.next_at::text as "nextAt", h.at::text as at,
      nullif(trim(concat_ws(' ', u.first_name, u.last_name)), '') as by
    from feedback_follow_ups h left join users u on u.id = h.user_id where h.feedback_id = ${r.feedbackId} and h.business_id = ${session.business!.id} order by h.at desc, h.id desc limit 50`);
  return { ...r, history: [...history] };
}

/** The job (locked) and its feedback row, made now when nobody asked yet. */
async function open(tx: Tx, session: Session, jobId: number) {
  if (!canCrm(session)) throw new AppError("You need permission: feedback.follow_up");
  const [job] = await tx.execute<{ id: number; mobile: string | null; customer: string; optOut: boolean }>(sql`select j.id::int as id, c.mobile, c.display_name as customer, coalesce(c.whatsapp_opt_out, false) as "optOut"
    from repair_jobs j join contacts c on c.id = j.contact_id where ${mine(session)} and j.id = ${jobId} for update of j`);
  if (!job) throw new AppError("Delivered job not found");
  const { id, token } = await requestFeedbackTx(tx, session.business!, "repair", jobId, session.user.id, null);
  const [f] = await tx.select().from(s.feedback).where(eq(s.feedback.id, id)).for("update");
  const log = (kind: string, note: string | null, nextAt: string | null = null, userId: number | null = session.user.id) =>
    tx.insert(s.feedbackFollowUps).values({ businessId: session.business!.id, feedbackId: id, kind, note, nextAt, userId });
  const set = (v: Partial<typeof s.feedback.$inferInsert>) => tx.update(s.feedback).set({ ...v, updatedAt: new Date() }).where(eq(s.feedback.id, id));
  return { job, f: f!, token, log, set };
}

export const crmCallSchema = z.object({
  jobId: z.coerce.number().int().positive(),
  result: z.enum(["answered", "no_answer", "later"]),
  rating: z.coerce.number().int().min(1).max(5).nullable().default(null),
  /** answered, but would not give stars */ noRating: z.boolean().default(false),
  note: z.preprocess((v) => (typeof v === "string" ? v.trim() || null : null), z.string().max(1000).nullable()),
  nextAt: z.preprocess((v) => (v === "" || v == null ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable()),
  /** an answered call back is settled */ close: z.boolean().default(false),
});

/**
 * Write down a call. No answer: only logged. Later: a call back on that day. Answered: the stars and words go on the
 * job's feedback (never over the customer's own answer) and a low one opens a call back, as from the link.
 */
export async function crmCallTx(tx: Tx, session: Session, input: z.infer<typeof crmCallSchema>) {
  const { f, log, set } = await open(tx, session, input.jobId);
  const tz = session.business!.timeZone, now = new Date(), today = localDay(now, tz);
  const say = (what: string) => (input.note ? `${what}: ${input.note}` : what);
  if (input.result === "no_answer") await log("call", say("No answer"));
  else if (input.result === "later") {
    if (!input.nextAt) throw new AppError("Pick the day to call again", "nextAt");
    if (input.nextAt < today) throw new AppError("Pick today or a later day", "nextAt");
    await log("call", say("Asked to call later"), input.nextAt);
    await set({ followUp: "open", followUpDue: input.nextAt, followUpUserId: f.followUpUserId ?? session.user.id });
  } else if (f.submittedAt) {
    if (!input.note && !input.close) throw new AppError("Write what the customer said", "note");
    await log("call", say("Answered"));
    if (input.close && f.followUp === "open") { await set({ followUp: "closed" }); await log("closed", null); }
  } else if (input.noRating) {
    await log("call", say("Answered, no rating"));
    await set({ followUp: "closed" });
  } else {
    if (!input.rating) throw new AppError("Pick the stars the customer gave", "rating");
    const settings = feedbackSettings(session.business!.settings as Record<string, unknown>), low = needsFollowUp(settings, input.rating);
    await log("call", say(`${input.rating} ★ on a call`));
    await set({ rating: input.rating, comment: input.note, submittedAt: now, editUntil: new Date(now.getTime() + settings.editDays * 86400_000),
      ...(low ? { followUp: "open", followUpDue: localDay(new Date(now.getTime() + settings.lowRating.withinDays * 86400_000), tz), followUpUserId: settings.lowRating.assignTo ?? f.followUpUserId }
        : f.followUp === "open" ? { followUp: "closed" } : {}) });
    if (low) await log("opened", `${input.rating} ★ — follow-up opened`, null, null);
  }
  await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "feedback", entityId: f.id, action: `crm_${input.result}` });
  return { id: f.id };
}

/** "Send message": marks the customer as asked and gives the link; the screen opens WhatsApp with it. */
export async function crmMessageTx(tx: Tx, session: Session, jobId: number) {
  const { job, f, token, log, set } = await open(tx, session, jobId);
  if (f.submittedAt) throw new AppError("This customer already gave feedback");
  if (!job.mobile) throw new AppError("This customer has no mobile number");
  if (job.optOut) throw new AppError("This customer asked not to get messages");
  await set({ channel: "whatsapp" });
  await log("whatsapp", "Feedback message");
  await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "feedback", entityId: f.id, action: "crm_message" });
  return { id: f.id, path: `/f/${token}` };
}

/**
 * "Ask for Google review": notes the send and gives the company's review link (Settings › Feedback). Anyone delivered
 * may be asked, rated or not, and they stay in the tab they were in: the review is written on Google, not here.
 */
export async function crmReviewTx(tx: Tx, session: Session, jobId: number) {
  const url = feedbackSettings(session.business!.settings as Record<string, unknown>).googleReviewUrl;
  if (!url) throw new AppError("Add your Google review link in Settings › Feedback");
  const { job, f, log } = await open(tx, session, jobId);
  if (!job.mobile) throw new AppError("This customer has no mobile number");
  if (job.optOut) throw new AppError("This customer asked not to get messages");
  await log("whatsapp", GOOGLE_ASK_NOTE);
  await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "feedback", entityId: f.id, action: "crm_google" });
  return { id: f.id, url };
}
