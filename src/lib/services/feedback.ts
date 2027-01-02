import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "@/lib/db/schema";
import type { FeedbackSource } from "@/lib/db/schema/feedback";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { localDay } from "@/lib/dates";
import { shopDaysWhere } from "@/lib/shop-day";
import { logEvent } from "@/lib/db/log";
import type { Tx } from "./stock";
import { newPublicToken } from "./shop-common";
import { askedQuestions, DELAY_MS, feedbackSettings, needsFollowUp, type FeedbackSettings } from "./feedback-config";
import { waEventOn, waRecipient, whatsappSettings } from "./whatsapp-settings";
import { businessCountry } from "@/lib/countries";
import { myLocationsSql } from "@/lib/auth/locations";
import { companyLinkOrigin } from "@/lib/company-origin";
import { linkBusiness } from "@/lib/db/tenant";

/**
 * Feedback (docs/30 §3, optional module `feedback`). A request is one `feedback` row per record (repair job, rental,
 * used device sold, bill) with a private link `/f/<token>`; the customer's answer lands on the same row. A low rating
 * opens a follow-up. Requests are made inside the record's own transaction (`autoFeedbackTx`) or by staff from the
 * record ("Ask for feedback"); the WhatsApp message, when the Cloud API is set up, is a `whatsapp_send` job.
 */
type Biz = { id: number; settings: unknown; timeZone?: string | null; countryId?: number | null; enabledModules?: Record<string, unknown> | null };
export const FEEDBACK_TOKEN_RE = /^\d+-[A-Za-z0-9_-]{22}$/;
export const feedbackOn = (biz: Pick<Biz, "enabledModules">) => !!biz.enabledModules?.feedback;

type Subject = { subject: string; contactId: number | null; staffUserId: number | null; locationId: number | null; walkIn: boolean; mobile: string | null; optOut: boolean; customer: string | null };

/** What is rated, who for and who by — read from the record itself. Null when the record isn't this business's. */
export async function subjectOf(tx: Tx, businessId: number, source: FeedbackSource, sourceId: number): Promise<Subject | null> {
  const contact = sql`coalesce(c.is_default, true) as walk_in, c.mobile, coalesce(c.whatsapp_opt_out, false) as opt_out, c.display_name as customer`;
  const q = {
    repair: sql`select concat_ws(' · ', j.job_no, nullif(concat_ws(' ', j.brand, j.model), '')) as subject, j.contact_id::int as contact_id, j.technician_id::int as staff, j.location_id::int as location_id, ${contact}
      from repair_jobs j left join contacts c on c.id = j.contact_id where j.id = ${sourceId} and j.business_id = ${businessId} and not j.is_internal`,
    rental: sql`select r.rent_no as subject, r.contact_id::int as contact_id, r.created_by::int as staff, r.location_id::int as location_id, ${contact}
      from rental_orders r left join contacts c on c.id = r.contact_id where r.id = ${sourceId} and r.business_id = ${businessId}`,
    used_device: sql`select concat_ws(' · ', sd.doc_no, nullif(concat_ws(' ', b.name, u.model), '')) as subject, sd.contact_id::int as contact_id, sd.created_by::int as staff, sd.location_id::int as location_id, ${contact}
      from used_device_details u join product_serials ps on ps.id = u.serial_id join products p on p.id = ps.product_id left join brands b on b.id = p.brand_id
      join document_lines sl on sl.id = ps.sale_line_id join documents sd on sd.id = sl.document_id left join contacts c on c.id = sd.contact_id
      where u.serial_id = ${sourceId} and u.business_id = ${businessId} and ps.status = 'sold'`,
    sale: sql`select d.doc_no as subject, d.contact_id::int as contact_id, d.created_by::int as staff, d.location_id::int as location_id, ${contact}
      from documents d left join contacts c on c.id = d.contact_id where d.id = ${sourceId} and d.business_id = ${businessId} and d.type = 'sale' and d.status = 'final'`,
  }[source];
  const [r] = await tx.execute<{ subject: string | null; contact_id: number | null; staff: number | null; location_id: number | null; walk_in: boolean; mobile: string | null; opt_out: boolean; customer: string | null }>(q);
  if (!r) return null;
  return { subject: r.subject || `#${sourceId}`, contactId: r.contact_id == null ? null : Number(r.contact_id), staffUserId: r.staff == null ? null : Number(r.staff), locationId: r.location_id == null ? null : Number(r.location_id),
    walkIn: !!r.walk_in, mobile: r.mobile, optOut: !!r.opt_out, customer: r.customer };
}

/** The request for a record: the existing one, or a new one. */
export async function requestFeedbackTx(tx: Tx, biz: Biz, source: FeedbackSource, sourceId: number, by: number | null, channel: string | null) {
  const [have] = await tx.select({ id: s.feedback.id, token: s.feedback.token }).from(s.feedback).where(and(eq(s.feedback.businessId, biz.id), eq(s.feedback.source, source), eq(s.feedback.sourceId, sourceId)));
  if (have) {
    // made earlier without sending (on delivery, or for a call): now it goes out
    if (channel) await tx.update(s.feedback).set({ channel, updatedAt: new Date() }).where(and(eq(s.feedback.id, have.id), isNull(s.feedback.channel)));
    return { id: have.id, token: have.token, created: false };
  }
  const sub = await subjectOf(tx, biz.id, source, sourceId);
  if (!sub) throw new AppError("Nothing to ask feedback for");
  const settings = feedbackSettings(biz.settings as Record<string, unknown>);
  const [row] = await tx.insert(s.feedback).values({
    businessId: biz.id, locationId: sub.locationId, source, sourceId, subject: sub.subject, contactId: sub.contactId, staffUserId: sub.staffUserId,
    token: `${await linkBusiness(tx, biz.id)}-${newPublicToken()}`, requestedBy: by, channel, questions: askedQuestions(settings, source),
  }).onConflictDoNothing().returning({ id: s.feedback.id, token: s.feedback.token });
  if (row) return { id: row.id, token: row.token, created: true };
  const [again] = await tx.select({ id: s.feedback.id, token: s.feedback.token }).from(s.feedback).where(and(eq(s.feedback.businessId, biz.id), eq(s.feedback.source, source), eq(s.feedback.sourceId, sourceId)));
  return { id: again!.id, token: again!.token, created: false };
}

/**
 * Hook for the record's own transaction (repair delivered, rental returned, used device sold, bill finalised): when the
 * module and this kind are on and the customer can be messaged, make the request and, with WhatsApp auto-messages on,
 * queue the message after the setting's delay. Never fails the caller's save.
 */
export async function autoFeedbackTx(tx: Tx, biz: Biz, source: FeedbackSource, sourceId: number, by: number | null): Promise<boolean> {
  if (!feedbackOn(biz)) return false;
  const settings = feedbackSettings(biz.settings as Record<string, unknown>);
  if (!settings.sources[source].on) return false;
  try {
    return await tx.transaction(async (sp) => {
      const sub = await subjectOf(sp, biz.id, source, sourceId);
      if (!sub || sub.walkIn || !sub.contactId) return false;
      if (source === "sale" && settings.saleOnceInDays > 0) {
        const [recent] = await sp.execute<{ n: number }>(sql`select count(*)::int as n from feedback where business_id = ${biz.id} and contact_id = ${sub.contactId}
          and requested_at > now() - make_interval(days => ${settings.saleOnceInDays})`);
        if (Number(recent?.n ?? 0) > 0) return false;
      }
      const r = await requestFeedbackTx(sp, biz, source, sourceId, by, null);
      if (r.created) await queueWhatsapp(sp, biz, settings, source, r.id, r.token, sub);
      return r.created;
    });
  } catch (e) {
    console.error("feedback request", e);
    return false;
  }
}

async function queueWhatsapp(tx: Tx, biz: Biz, settings: FeedbackSettings, source: FeedbackSource, id: number, token: string, sub: Subject) {
  const bs = biz.settings as Record<string, unknown> | null;
  if (sub.optOut || !waEventOn(bs, "feedback_request")) return;
  const w = whatsappSettings(bs);
  const to = waRecipient(sub.mobile, businessCountry(biz as never), w.countryCode);
  if (!to) return;
  const base = w.linkBase || ((await companyLinkOrigin(biz.id)) ?? "");
  const runAfter = new Date(Date.now() + DELAY_MS[settings.sources[source].delay]);
  await tx.insert(s.jobs).values({
    kind: "whatsapp_send", class: "light", businessId: biz.id, priority: 5, maxAttempts: 5, runAfter, idempotencyKey: `wa:${biz.id}:feedback:${id}`,
    payload: { entity: "feedback", entityId: id, event: "feedback_request", to, template: w.events.feedback_request.template, language: w.language, params: [sub.customer ?? "", sub.subject, `${base}/f/${token}`] },
  }).onConflictDoNothing();
  await tx.update(s.feedback).set({ channel: "whatsapp", updatedAt: new Date() }).where(eq(s.feedback.id, id));
}

// ───────────────────────────── the public page ─────────────────────────────
export type PublicFeedback = {
  id: number; businessId: number; locationId: number | null; businessName: string; timeZone: string; source: FeedbackSource; subject: string; customer: string | null;
  title: string; questions: Array<{ key: string; label: string }>; recommendAsked: boolean; commentAsked: boolean;
  answer: { rating: number; aspects: Record<string, number>; comment: string | null; recommend: boolean | null; submittedAt: string; editedAt: string | null } | null;
  editable: boolean; editUntil: string | null; googleUrl: string | null; billLink: string | null;
};

/** The page's data for a token (no session: the token is the key). */
export async function feedbackByToken(tx: Tx, token: string): Promise<PublicFeedback | null> {
  if (!FEEDBACK_TOKEN_RE.test(token)) return null;
  const [r] = await tx.execute<Record<string, unknown>>(sql`
    select f.*, b.name as business_name, b.settings as biz_settings, coalesce(b.time_zone, 'Asia/Kolkata') as tz, c.display_name as customer,
           case f.source
             when 'repair' then (select d.public_id from repair_jobs j join documents d on d.id = j.sale_document_id where j.id = f.source_id and d.status = 'final')
             when 'rental' then (select d.public_id from rental_orders o join documents d on d.id = o.sale_document_id where o.id = f.source_id and d.status = 'final')
             when 'used_device' then (select d.public_id from product_serials ps join document_lines l on l.id = ps.sale_line_id join documents d on d.id = l.document_id where ps.id = f.source_id)
             when 'sale' then (select d.public_id from documents d where d.id = f.source_id)
           end as bill_public_id
      from feedback f join businesses b on b.id = f.business_id left join contacts c on c.id = f.contact_id
     where f.token = ${token}`);
  if (!r) return null;
  const settings = feedbackSettings(r.biz_settings as Record<string, unknown>);
  const source = r.source as FeedbackSource;
  const editUntil = r.edit_until ? new Date(String(r.edit_until)) : null;
  const submitted = r.submitted_at != null;
  const qs = (r.questions as Array<{ key: string; label: string }>)?.length ? (r.questions as Array<{ key: string; label: string }>) : askedQuestions(settings, source);
  return {
    id: Number(r.id), businessId: Number(r.business_id), locationId: r.location_id == null ? null : Number(r.location_id), businessName: String(r.business_name), timeZone: String(r.tz),
    source, subject: String(r.subject), customer: (r.customer as string | null) ?? null,
    title: settings.sources[source].title, questions: qs, recommendAsked: settings.recommend, commentAsked: settings.comment,
    answer: submitted ? { rating: Number(r.rating), aspects: (r.aspects as Record<string, number>) ?? {}, comment: (r.comment as string | null) ?? null, recommend: (r.recommend as boolean | null) ?? null,
      submittedAt: new Date(String(r.submitted_at)).toISOString(), editedAt: r.edited_at ? new Date(String(r.edited_at)).toISOString() : null } : null,
    editable: !submitted || (!!editUntil && editUntil.getTime() > Date.now()),
    editUntil: editUntil ? editUntil.toISOString() : null,
    googleUrl: settings.googleAsk && settings.googleReviewUrl ? settings.googleReviewUrl : null,
    billLink: r.bill_public_id ? `/i/${r.bill_public_id}` : null,
  };
}

export const submitSchema = z.object({
  rating: z.coerce.number().int().min(1, "Tap the stars").max(5),
  aspects: z.record(z.string().max(40), z.coerce.number().int().min(1).max(5)).default({}),
  comment: z.preprocess((v) => (typeof v === "string" ? v.trim() || null : null), z.string().max(2000).nullable()),
  recommend: z.boolean().nullable().default(null),
});

/** The customer sends (or changes) their answer. A low rating opens a follow-up once. */
export async function submitFeedbackTx(tx: Tx, token: string, input: z.infer<typeof submitSchema>) {
  if (!FEEDBACK_TOKEN_RE.test(token)) throw new AppError("This link is not valid");
  const [f] = await tx.execute<{ id: number; business_id: number; source: FeedbackSource; staff_user_id: number | null; submitted_at: string | null; edit_until: string | null; follow_up: string; settings: Record<string, unknown> | null; tz: string | null; questions: Array<{ key: string }> }>(sql`
    select f.id::int as id, f.business_id::int as business_id, f.source, f.staff_user_id::int as staff_user_id, f.submitted_at::text as submitted_at, f.edit_until::text as edit_until, f.follow_up, f.questions,
           b.settings, b.time_zone as tz
      from feedback f join businesses b on b.id = f.business_id where f.token = ${token} for update of f`);
  if (!f) throw new AppError("This link is not valid");
  if (f.submitted_at && (!f.edit_until || new Date(f.edit_until).getTime() <= Date.now())) throw new AppError("This feedback can't be changed any more — thank you!");
  const settings = feedbackSettings(f.settings);
  const allowed = new Set((f.questions?.length ? f.questions : askedQuestions(settings, f.source)).map((q) => q.key));
  const aspects = Object.fromEntries(Object.entries(input.aspects).filter(([k]) => allowed.has(k)));
  const now = new Date();
  await tx.update(s.feedback).set({
    rating: input.rating, aspects, comment: settings.comment ? input.comment : null, recommend: settings.recommend ? input.recommend : null,
    ...(f.submitted_at ? { editedAt: now } : { submittedAt: now, editUntil: new Date(now.getTime() + settings.editDays * 86400_000) }),
    updatedAt: now,
  }).where(eq(s.feedback.id, f.id));
  // closed without an answer (would not rate on a call), then a low rating by the link: open it again
  if ((f.follow_up === "none" || (f.follow_up === "closed" && !f.submitted_at)) && needsFollowUp(settings, input.rating)) {
    const due = new Date(now.getTime() + settings.lowRating.withinDays * 86400_000);
    const assign = settings.lowRating.assignTo ?? null;
    await tx.update(s.feedback).set({ followUp: "open", followUpUserId: assign, followUpDue: localDay(due, f.tz) }).where(eq(s.feedback.id, f.id));
    await tx.insert(s.feedbackFollowUps).values({ businessId: f.business_id, feedbackId: f.id, kind: "opened", note: `${input.rating} ★ — follow-up opened`, userId: null });
  }
  return { id: f.id, rating: input.rating };
}

export async function googleClickedTx(tx: Tx, token: string) {
  if (!FEEDBACK_TOKEN_RE.test(token)) return;
  await tx.execute(sql`update feedback set google_clicked_at = coalesce(google_clicked_at, now()) where token = ${token} and submitted_at is not null`);
}

// ───────────────────────────── staff ─────────────────────────────
export const FEEDBACK_TABS = ["all", "repair", "rental", "used_device", "sale", "follow_up", "waiting"] as const;
export type FeedbackTab = (typeof FEEDBACK_TABS)[number];
export type FeedbackFilter = { tab: FeedbackTab; q: string; stars: number | null; staff: number | null; from: string | null; to: string | null };
export function cleanFeedbackFilter(raw: Record<string, unknown>): FeedbackFilter {
  const tab = (FEEDBACK_TABS as readonly string[]).includes(String(raw.tab)) ? (raw.tab as FeedbackTab) : "all";
  const n = (v: unknown) => { const x = Number(v); return Number.isInteger(x) && x > 0 ? x : null; };
  const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const stars = n(raw.stars);
  return { tab, q: typeof raw.q === "string" ? raw.q.slice(0, 80) : "", stars: stars && stars <= 5 ? stars : null, staff: n(raw.staff), from: day(raw.from), to: day(raw.to) };
}

/** Rows a user may see: everyone's with `feedback.view_all_staff`, else only ratings of their own work. */
const scope = (session: Session) => sql`${can(session, "feedback.view_all_staff") ? sql`` : sql`and f.staff_user_id = ${session.user.id}`} and ${myLocationsSql(session, "f.location_id")}`; // own shops only
const range = (session: Session, f: Pick<FeedbackFilter, "from" | "to">, col = "f.submitted_at") => {
  return f.from || f.to ? sql`and ${shopDaysWhere(session.business, sql.raw(col), f.from, f.to)}` : sql``; // the shop's days, like every list
};

export type FeedbackRow = {
  id: number; source: FeedbackSource; sourceId: number; subject: string; customer: string | null; contactId: number | null; staff: string | null; rating: number | null;
  aspects: Record<string, number>; comment: string | null; recommend: boolean | null; submittedAt: string | null; requestedAt: string; followUp: string; followUpDue: string | null; edited: boolean;
};
export const FEEDBACK_PAGE = 50;
/** The staff filter and the search, for the list and the figures above it (expects `contacts c` joined). */
function who(f: Partial<Pick<FeedbackFilter, "q" | "staff">>) {
  const term = (f.q ?? "").trim(), like = `%${term.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  return sql`${f.staff ? sql`and f.staff_user_id = ${f.staff}` : sql``} ${term ? sql`and (f.subject ilike ${like} or c.display_name ilike ${like} or c.mobile ilike ${like} or f.comment ilike ${like})` : sql``}`;
}

export async function listFeedback(db: Tx, session: Session, f: FeedbackFilter, page = 1) {
  const bid = session.business!.id;
  const where = sql`f.business_id = ${bid} ${scope(session)}
    ${f.tab === "waiting" ? sql`and f.submitted_at is null and f.follow_up <> 'closed'` : f.tab === "follow_up" ? sql`` : sql`and f.submitted_at is not null`}
    ${f.tab === "follow_up" ? sql`and f.follow_up = 'open'` : sql``}
    ${(["repair", "rental", "used_device", "sale"] as string[]).includes(f.tab) ? sql`and f.source = ${f.tab}` : sql``}
    ${f.stars ? sql`and f.rating = ${f.stars}` : sql``} ${who(f)}
    ${range(session, f, f.tab === "waiting" ? "f.requested_at" : f.tab === "follow_up" ? "coalesce(f.submitted_at, f.requested_at)" : "f.submitted_at")}`;
  const order = f.tab === "follow_up" ? sql`f.follow_up_due nulls last, f.submitted_at desc` : f.tab === "waiting" ? sql`f.requested_at desc` : sql`f.submitted_at desc`;
  const [rows, [cnt]] = await Promise.all([
    db.execute<Record<string, unknown>>(sql`select f.id::int as id, f.source, f.source_id::int as source_id, f.subject, c.display_name as customer, f.contact_id::int as contact_id,
        nullif(trim(concat_ws(' ', u.first_name, u.last_name)), '') as staff, f.rating, f.aspects, f.comment, f.recommend, f.submitted_at, f.requested_at, f.follow_up, f.follow_up_due::text as follow_up_due, f.edited_at
      from feedback f left join contacts c on c.id = f.contact_id left join users u on u.id = f.staff_user_id where ${where}
      order by ${order}, f.id desc limit ${FEEDBACK_PAGE} offset ${(page - 1) * FEEDBACK_PAGE}`),
    db.execute<{ n: number }>(sql`select count(*)::int as n from feedback f left join contacts c on c.id = f.contact_id where ${where}`),
  ]);
  return {
    rows: rows.map((r): FeedbackRow => ({
      id: Number(r.id), source: r.source as FeedbackSource, sourceId: Number(r.source_id), subject: String(r.subject), customer: (r.customer as string | null) ?? null, contactId: r.contact_id == null ? null : Number(r.contact_id),
      staff: (r.staff as string | null) ?? null, rating: r.rating == null ? null : Number(r.rating), aspects: (r.aspects as Record<string, number>) ?? {}, comment: (r.comment as string | null) ?? null,
      recommend: (r.recommend as boolean | null) ?? null, submittedAt: r.submitted_at ? new Date(String(r.submitted_at)).toISOString() : null, requestedAt: new Date(String(r.requested_at)).toISOString(),
      followUp: String(r.follow_up), followUpDue: (r.follow_up_due as string | null) ?? null, edited: r.edited_at != null,
    })),
    total: Number(cnt?.n ?? 0), page, pageSize: FEEDBACK_PAGE,
  };
}

export type FeedbackSummary = { average: number | null; answered: number; asked: number; recommend: number | null; followOpen: number; dist: Record<1 | 2 | 3 | 4 | 5, number>;
  bySource: Array<{ source: FeedbackSource; answered: number; average: number | null }>; aspects: Array<{ key: string; label: string; average: number; n: number }>; tabs: Record<FeedbackTab, number> };

/**
 * The figures above the list. They follow its dates, staff member, search and kind tab; not the chosen stars, because the
 * star bars are where stars are picked. Each tab's count is what that tab lists under every filter, stars included.
 */
export async function feedbackSummary(db: Tx, session: Session, f: Pick<FeedbackFilter, "from" | "to"> & Partial<FeedbackFilter>): Promise<FeedbackSummary> {
  const bid = session.business!.id;
  const all = sql`f.business_id = ${bid} ${scope(session)} ${who(f)}`;
  const kind = f.tab && (["repair", "rental", "used_device", "sale"] as string[]).includes(f.tab) ? sql`and f.source = ${f.tab}` : sql``;
  const where = sql`${all} ${kind}`, stars = f.stars ? sql`and f.rating = ${f.stars}` : sql``;
  const answered = sql`f.submitted_at is not null ${range(session, f)} ${stars}`;
  const [k] = await db.execute<Record<string, number | string | null>>(sql`select
      round(avg(f.rating) filter (where f.submitted_at is not null ${range(session, f)}), 1)::text as average,
      count(*) filter (where f.submitted_at is not null ${range(session, f)})::int as answered,
      count(*) filter (where true ${range(session, f, "f.requested_at")})::int as asked,
      round(100.0 * count(*) filter (where f.recommend ${range(session, f)}) / nullif(count(*) filter (where f.recommend is not null ${range(session, f)}), 0))::int as recommend,
      ${sql.join([1, 2, 3, 4, 5].map((n) => sql`count(*) filter (where f.rating = ${n} ${range(session, f)})::int as ${sql.raw(`d${n}`)}`), sql`, `)},
      1 as one from feedback f left join contacts c on c.id = f.contact_id where ${where}`);
  const [t] = await db.execute<Record<string, number>>(sql`select
      count(*) filter (where ${answered})::int as t_all,
      count(*) filter (where f.follow_up = 'open' ${range(session, f, "coalesce(f.submitted_at, f.requested_at)")} ${stars})::int as follow_open,
      count(*) filter (where f.submitted_at is null and f.follow_up <> 'closed' ${range(session, f, "f.requested_at")} ${stars})::int as t_waiting,
      ${sql.join((["repair", "rental", "used_device", "sale"] as const).map((x) => sql`count(*) filter (where ${answered} and f.source = ${x})::int as ${sql.raw(`t_${x}`)}`), sql`, `)}
    from feedback f left join contacts c on c.id = f.contact_id where ${all}`);
  const bySrc = await db.execute<{ source: FeedbackSource; n: number; avg: string | null }>(sql`select f.source, count(*)::int as n, round(avg(f.rating), 1)::text as avg
    from feedback f left join contacts c on c.id = f.contact_id where ${where} and f.submitted_at is not null ${range(session, f)} group by 1 order by 1`);
  const asp = await db.execute<{ key: string; avg: string; n: number }>(sql`select a.key, round(avg(a.value::int), 1)::text as avg, count(*)::int as n
    from feedback f left join contacts c on c.id = f.contact_id cross join lateral jsonb_each_text(f.aspects) a where ${where} and f.submitted_at is not null ${range(session, f)} group by 1 order by 1`);
  const labels = new Map<string, string>();
  const settings = feedbackSettings(session.business!.settings as Record<string, unknown>);
  for (const src of Object.values(settings.sources)) for (const q of src.questions) if (!labels.has(q.key)) labels.set(q.key, q.label);
  const n = (v: unknown) => Number(v ?? 0);
  return {
    average: k?.average == null ? null : Number(k.average), answered: n(k?.answered), asked: n(k?.asked), recommend: k?.recommend == null ? null : Number(k.recommend), followOpen: n(t?.follow_open),
    dist: { 1: n(k?.d1), 2: n(k?.d2), 3: n(k?.d3), 4: n(k?.d4), 5: n(k?.d5) },
    bySource: bySrc.map((r) => ({ source: r.source, answered: Number(r.n), average: r.avg == null ? null : Number(r.avg) })),
    aspects: asp.map((r) => ({ key: r.key, label: labels.get(r.key) ?? r.key.replace(/_/g, " "), average: Number(r.avg), n: Number(r.n) })),
    tabs: { all: n(t?.t_all), waiting: n(t?.t_waiting), follow_up: n(t?.follow_open), repair: n(t?.t_repair), rental: n(t?.t_rental), used_device: n(t?.t_used_device), sale: n(t?.t_sale) },
  };
}

/** Ratings per staff member (technician / salesperson at the time). */
export async function staffRatings(db: Tx, session: Session, f: Pick<FeedbackFilter, "from" | "to">) {
  return db.execute<{ staff_id: number | null; staff: string | null; n: number; avg: string; low: number; recommend: number | null }>(sql`
    select f.staff_user_id::int as staff_id, nullif(trim(concat_ws(' ', u.first_name, u.last_name)), '') as staff, count(*)::int as n, round(avg(f.rating), 2)::text as avg,
           count(*) filter (where f.rating <= 3)::int as low, round(100.0 * count(*) filter (where f.recommend) / nullif(count(*) filter (where f.recommend is not null), 0))::int as recommend
      from feedback f left join users u on u.id = f.staff_user_id
     where f.business_id = ${session.business!.id} and f.submitted_at is not null ${scope(session)} ${range(session, f)}
     group by 1, 2 order by avg(f.rating) desc, count(*) desc`);
}

export type FeedbackDetail = FeedbackRow & {
  questions: Array<{ key: string; label: string }>; mobile: string | null; token: string; followUpUser: string | null; googleClicked: boolean;
  history: Array<{ id: number; kind: string; note: string | null; nextAt: string | null; by: string | null; at: string }>;
};
export async function getFeedback(db: Tx, session: Session, id: number): Promise<FeedbackDetail | null> {
  const [r] = await db.execute<Record<string, unknown>>(sql`select f.*, c.display_name as customer, c.mobile, nullif(trim(concat_ws(' ', u.first_name, u.last_name)), '') as staff,
      nullif(trim(concat_ws(' ', fu.first_name, fu.last_name)), '') as follow_user
    from feedback f left join contacts c on c.id = f.contact_id left join users u on u.id = f.staff_user_id left join users fu on fu.id = f.follow_up_user_id
    where f.id = ${id} and f.business_id = ${session.business!.id} ${scope(session)}`);
  if (!r) return null;
  const hist = await db.execute<{ id: number; kind: string; note: string | null; next_at: string | null; by: string | null; at: string }>(sql`
    select h.id::int as id, h.kind, h.note, h.next_at::text as next_at, nullif(trim(concat_ws(' ', u.first_name, u.last_name)), '') as by, h.at::text as at
      from feedback_follow_ups h left join users u on u.id = h.user_id where h.feedback_id = ${id} order by h.at, h.id`);
  return {
    id: Number(r.id), source: r.source as FeedbackSource, sourceId: Number(r.source_id), subject: String(r.subject), customer: (r.customer as string | null) ?? null, contactId: r.contact_id == null ? null : Number(r.contact_id),
    staff: (r.staff as string | null) ?? null, rating: r.rating == null ? null : Number(r.rating), aspects: (r.aspects as Record<string, number>) ?? {}, comment: (r.comment as string | null) ?? null,
    recommend: (r.recommend as boolean | null) ?? null, submittedAt: r.submitted_at ? new Date(String(r.submitted_at)).toISOString() : null, requestedAt: new Date(String(r.requested_at)).toISOString(),
    followUp: String(r.follow_up), followUpDue: r.follow_up_due ? String(r.follow_up_due).slice(0, 10) : null, edited: r.edited_at != null,
    questions: (r.questions as Array<{ key: string; label: string }>) ?? [], mobile: (r.mobile as string | null) ?? null, token: String(r.token), followUpUser: (r.follow_user as string | null) ?? null,
    googleClicked: r.google_clicked_at != null,
    history: hist.map((h) => ({ id: Number(h.id), kind: h.kind, note: h.note, nextAt: h.next_at, by: h.by, at: new Date(h.at).toISOString() })),
  };
}

export const followUpSchema = z.object({
  id: z.coerce.number().int().positive(),
  kind: z.enum(["call", "whatsapp", "note", "reopen"]),
  note: z.preprocess((v) => (typeof v === "string" ? v.trim() || null : null), z.string().max(1000).nullable()),
  nextAt: z.preprocess((v) => (v === "" || v == null ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable()),
  close: z.boolean().default(false),
  assignTo: z.preprocess((v) => (v === "" || v == null ? undefined : v), z.coerce.number().int().positive().optional()),
});

/** Staff log a call / message / note on a rating; optionally close the follow-up, set the next call, or hand it on. */
export async function addFollowUpTx(tx: Tx, session: Session, input: z.infer<typeof followUpSchema>) {
  const bid = session.business!.id;
  const [f] = await tx.execute<{ id: number; follow_up: string }>(sql`select id::int as id, follow_up from feedback f where id = ${input.id} and business_id = ${bid} and ${myLocationsSql(session, "f.location_id")} ${can(session, "feedback.view_all_staff") ? sql`` : sql`and (staff_user_id = ${session.user.id} or follow_up_user_id = ${session.user.id})`} for update`);
  if (!f) throw new AppError("Feedback not found");
  if (input.kind === "note" && !input.note && !input.close && !input.nextAt && !input.assignTo) throw new AppError("Write what happened", "note");
  await tx.insert(s.feedbackFollowUps).values({ businessId: bid, feedbackId: f.id, kind: input.kind, note: input.note, nextAt: input.nextAt, userId: session.user.id });
  const state = input.kind === "reopen" ? "open" : input.close ? "closed" : f.follow_up === "none" ? "open" : f.follow_up;
  await tx.update(s.feedback).set({
    followUp: state, ...(input.nextAt ? { followUpDue: input.nextAt } : {}), ...(input.assignTo ? { followUpUserId: input.assignTo } : {}),
    ...(state === "open" && !input.assignTo && f.follow_up === "none" ? { followUpUserId: session.user.id } : {}), updatedAt: new Date(),
  }).where(eq(s.feedback.id, f.id));
  if (input.close) await tx.insert(s.feedbackFollowUps).values({ businessId: bid, feedbackId: f.id, kind: "closed", note: null, userId: session.user.id });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "feedback", entityId: f.id, action: `follow_up_${input.kind}` });
  return { id: f.id, followUp: state };
}

/** The rating badge on a record's page. */
export async function feedbackFor(db: Tx, session: Session, source: FeedbackSource, sourceId: number) {
  const [r] = await db.execute<{ id: number; token: string; rating: number | null; submitted_at: string | null; follow_up: string; comment: string | null }>(sql`
    select id::int as id, token, rating, submitted_at::text as submitted_at, follow_up, comment from feedback where business_id = ${session.business!.id} and source = ${source} and source_id = ${sourceId}`);
  return r ? { id: Number(r.id), path: `/f/${r.token}`, rating: r.rating, answered: r.submitted_at != null, followUp: r.follow_up, comment: r.comment } : null;
}

/** Feedback tile: how many follow-ups are open / overdue (Home page). */
export async function openFollowUps(db: Tx, session: Session) {
  const today = localDay(new Date(), session.business!.timeZone);
  const [r] = await db.execute<{ open: number; overdue: number }>(sql`select count(*)::int as open, count(*) filter (where follow_up_due < ${today}::date)::int as overdue
    from feedback f where f.business_id = ${session.business!.id} and f.follow_up = 'open' ${scope(session)}`);
  return { open: Number(r?.open ?? 0), overdue: Number(r?.overdue ?? 0) };
}

/** After a bill is finalised: one request per used device on it (they are rated as used devices), else the bill's own. */
export async function saleFeedbackTx(tx: Tx, session: Session, docId: number) {
  const biz = session.business!;
  const used = await tx.execute<{ id: number }>(sql`select ps.id::int as id from product_serials ps join used_device_details u on u.serial_id = ps.id
    join document_lines l on l.id = ps.sale_line_id where l.document_id = ${docId} and ps.business_id = ${biz.id} limit 3`);
  if (used.length) { for (const u of used) await autoFeedbackTx(tx, biz, "used_device", Number(u.id), session.user.id); return; }
  await autoFeedbackTx(tx, biz, "sale", docId, session.user.id);
}
