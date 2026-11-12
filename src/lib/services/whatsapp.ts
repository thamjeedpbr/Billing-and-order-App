import "server-only";
import { and, eq, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { getDb, schema } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import type { Session } from "@/lib/auth/session";
import { seal, open } from "@/lib/db/secret-box";
import type { Tx } from "./stock";
import { advancesFor } from "./shop-common";
import { businessCountry } from "@/lib/countries";
import { WA_EVENTS, WA_EVENT_LABEL, waEventOn, waRecipient, whatsappSettings, type WaEvent, type WhatsappSettings } from "./whatsapp-settings";

/**
 * WhatsApp Cloud API auto-messages (docs/25, docs/12). An event (job received, ready, …) enqueues one `whatsapp_send`
 * job inside the record's own transaction — idempotency key per business + record + event, so a retried action or a
 * status that comes back never sends twice. The light job runner sends the approved template through the Graph API,
 * retries network / 5xx / rate-limit failures with the job system's back-off, and writes the result on the record's
 * timeline (repair_status_events / rental_events). Off by default: nothing is queued and the click-to-chat prompts stay.
 *
 * `fetch` is looked up at call time (globalThis), so tests stub it; nothing here is cached at module scope.
 */
export const GRAPH_VERSION = "v20.0";
export const WA_JOB_KIND = "whatsapp_send";
const MAX_ATTEMPTS = 5;

type Biz = { id: number; settings: unknown; currencySymbol?: string | null; timeZone?: string | null; countryId?: number | null };
export type WaPayload = { entity: "repair_job" | "rental"; entityId: number; event: WaEvent; to: string; template: string; language: string; params: string[] };

// ───────────────────────────── Graph API ─────────────────────────────
export type SendResult = { ok: true; messageId: string | null } | { ok: false; status: number; error: string; retry: boolean };

/** One template message. Never throws: network errors and Graph errors come back with `retry` set when worth retrying. */
export async function sendTemplate(o: { phoneNumberId: string; token: string; to: string; template: string; language: string; params: string[] }): Promise<SendResult> {
  const body = {
    messaging_product: "whatsapp", recipient_type: "individual", to: o.to, type: "template",
    template: {
      name: o.template, language: { code: o.language },
      ...(o.params.length ? { components: [{ type: "body", parameters: o.params.map((t) => ({ type: "text", text: clip(t) })) }] } : {}),
    },
  };
  let res: Response;
  try {
    res = await globalThis.fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${encodeURIComponent(o.phoneNumberId)}/messages`, {
      method: "POST", headers: { Authorization: `Bearer ${o.token}`, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    return { ok: false, status: 0, error: `Could not reach WhatsApp: ${e instanceof Error ? e.message : String(e)}`, retry: true };
  }
  const json = (await res.json().catch(() => null)) as { messages?: Array<{ id?: string }>; error?: { message?: string; code?: number; error_data?: { details?: string } } } | null;
  if (res.ok && !json?.error) return { ok: true, messageId: json?.messages?.[0]?.id ?? null };
  const code = json?.error?.code;
  const msg = [json?.error?.message, json?.error?.error_data?.details].filter(Boolean).join(" — ") || `HTTP ${res.status}`;
  // 429 / 5xx and Meta's throttling codes are worth another try; a bad token, template or number is not
  const retry = res.status === 429 || res.status >= 500 || code === 4 || code === 80007 || code === 130429 || code === 131048 || code === 131056;
  return { ok: false, status: res.status, error: code ? `${msg} (code ${code})` : msg, retry };
}
/** Meta rejects body parameters with new lines, tabs or more than four spaces in a row. */
const clip = (t: string) => (t || "-").replace(/[\r\n\t]+/g, " ").replace(/ {4,}/g, "   ").slice(0, 1000);

// ───────────────────────────── enqueue (inside the record's transaction) ─────────────────────────────
async function enqueueTx(tx: Tx, businessId: number, payload: WaPayload, key: string) {
  await tx.insert(s.jobs).values({ kind: WA_JOB_KIND, class: "light", payload, businessId, priority: 3, maxAttempts: MAX_ATTEMPTS, idempotencyKey: key }).onConflictDoNothing();
}

const money = (biz: Biz, v: Decimal.Value) => `${biz.currencySymbol ?? ""}${new Decimal(v).toFixed(2)}`;
const dateTime = (biz: Biz, d: Date) => new Intl.DateTimeFormat("en-IN", { timeZone: biz.timeZone || "Asia/Kolkata", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }).format(d);
const linkBase = (w: WhatsappSettings) => w.linkBase || (process.env.APP_URL ?? "").replace(/\/+$/, "");

/** Repair status → its auto event (only these four send anything). */
const REPAIR_STATUS_EVENT: Record<string, WaEvent> = { received: "repair_received", waiting_approval: "repair_approval", ready: "repair_ready", delivered: "repair_delivered" };

/** Hook for repair.ts: a job moved to `to` (or was created, `to` = received). Cheap no-op while auto-messages are off. */
export async function waRepairStatus(tx: Tx, biz: Biz, jobId: number, to: string | null | undefined) {
  const event = to ? REPAIR_STATUS_EVENT[to] : undefined;
  if (event) await waRepairEvent(tx, biz, jobId, event);
}

export async function waRepairEvent(tx: Tx, biz: Biz, jobId: number, event: WaEvent) {
  const settings = biz.settings as Record<string, unknown> | null;
  if (!waEventOn(settings, event)) return false;
  const w = whatsappSettings(settings);
  const [j] = await tx.execute<{ job_no: string; brand: string | null; model: string | null; token: string; internal: boolean; customer: string; mobile: string | null; total: string | null; estimate: string | null }>(sql`
    select j.job_no, j.brand, j.model, j.public_token as token, j.is_internal as internal, c.display_name as customer, c.mobile,
           d.grand_total::text as total, j.estimate::text as estimate
      from repair_jobs j join contacts c on c.id = j.contact_id left join documents d on d.id = j.sale_document_id
     where j.id = ${jobId} and j.business_id = ${biz.id}`);
  if (!j || j.internal) return false;
  const to = waRecipient(j.mobile, businessCountry(biz), w.countryCode);
  if (!to) return false;
  const device = [j.brand, j.model].filter(Boolean).join(" ") || "device";
  const link = `${linkBase(w)}/t/${j.token}`;
  const total = new Decimal(j.total ?? 0);
  let params: string[];
  if (event === "repair_received") params = [j.customer, j.job_no, device, link];
  else if (event === "repair_approval") params = [j.customer, j.job_no, device, money(biz, total), money(biz, j.estimate ?? 0), link];
  else if (event === "repair_ready") {
    const left = new Decimal((await advancesFor(tx, biz.id, "repair_job", jobId)).left);
    params = [j.customer, j.job_no, device, money(biz, Decimal.max(total.minus(Decimal.max(left, 0)), 0)), link];
  } else if (event === "repair_delivered") params = [j.customer, j.job_no, device, money(biz, total)];
  else return false;
  await enqueueTx(tx, biz.id, { entity: "repair_job", entityId: jobId, event, to, template: w.events[event].template, language: w.language, params }, `wa:${biz.id}:repair:${jobId}:${event}`);
  return true;
}

/** Hook for rentals: quote made, due back soon, overdue. `round` keeps reminders apart after an extension (new end time). */
export async function waRentalEvent(tx: Tx, biz: Biz, rentalId: number, event: WaEvent, round = "") {
  const settings = biz.settings as Record<string, unknown> | null;
  if (!waEventOn(settings, event) || !event.startsWith("rental_")) return false;
  const w = whatsappSettings(settings);
  const [r] = await tx.select({ r: s.rentalOrders, customer: s.contacts.displayName, mobile: s.contacts.mobile }).from(s.rentalOrders)
    .innerJoin(s.contacts, eq(s.contacts.id, s.rentalOrders.contactId)).where(and(eq(s.rentalOrders.id, rentalId), eq(s.rentalOrders.businessId, biz.id)));
  if (!r) return false;
  const to = waRecipient(r.mobile, businessCountry(biz), w.countryCode);
  if (!to) return false;
  const link = `${linkBase(w)}/r/${r.r.publicToken}`;
  let params: string[];
  if (event === "rental_quote") {
    const { totalsOf, linesOf, addonsOf } = await import("./rental");
    const t = totalsOf(r.r, await linesOf(tx, rentalId), await addonsOf(tx, rentalId));
    params = [r.customer, r.r.rentNo, dateTime(biz, r.r.startAt), dateTime(biz, r.r.endAt), money(biz, t.total), link];
  } else params = [r.customer, r.r.rentNo, dateTime(biz, r.r.endAt), link];
  await enqueueTx(tx, biz.id, { entity: "rental", entityId: rentalId, event, to, template: w.events[event].template, language: w.language, params }, `wa:${biz.id}:rental:${rentalId}:${event}${round ? `:${round}` : ""}`);
  return true;
}

/**
 * Hourly from the rental job (jobs/queue.ts rental_daily): out rentals due back within 24 h get the reminder (not in the
 * first hour after hand over), out rentals past their end + grace get the overdue message — once per end time, so an
 * extension that runs late again is told again. Older than 7 days overdue is left alone (switching this on later must
 * not message every old rental).
 */
export async function whatsappRentalScan(tx: Tx, biz: Biz) {
  const settings = biz.settings as Record<string, unknown> | null;
  const due = waEventOn(settings, "rental_due"), overdue = waEventOn(settings, "rental_overdue");
  if (!due && !overdue) return { due: 0, overdue: 0 };
  const grace = Math.max(0, Number(((settings ?? {}) as { rental?: { graceMinutes?: unknown } }).rental?.graceMinutes ?? 0) || 0);
  let nDue = 0, nOver = 0;
  if (due) {
    const rows = await tx.execute<{ id: number; end_at: string }>(sql`
      select id::int, extract(epoch from end_at)::bigint::text as end_at from rental_orders
       where business_id = ${biz.id} and status = 'out' and end_at > now() and end_at <= now() + interval '24 hours'
         and coalesce(handed_over_at, created_at) <= now() - interval '1 hour'
       order by end_at limit 200`);
    for (const r of rows) if (await waRentalEvent(tx, biz, r.id, "rental_due", r.end_at)) nDue++;
  }
  if (overdue) {
    const rows = await tx.execute<{ id: number; end_at: string }>(sql`
      select id::int, extract(epoch from end_at)::bigint::text as end_at from rental_orders
       where business_id = ${biz.id} and status = 'out' and end_at + make_interval(mins => ${grace}) < now() and end_at > now() - interval '7 days'
       order by end_at limit 200`);
    for (const r of rows) if (await waRentalEvent(tx, biz, r.id, "rental_overdue", r.end_at)) nOver++;
  }
  return { due: nDue, overdue: nOver };
}

// ───────────────────────────── the job ─────────────────────────────
type JobRow = typeof schema.jobs.$inferSelect;

async function onTimeline(db: Tx, businessId: number, p: WaPayload, note: string) {
  if (p.entity === "repair_job") {
    const [j] = await db.select({ status: s.repairJobs.status }).from(s.repairJobs).where(and(eq(s.repairJobs.id, p.entityId), eq(s.repairJobs.businessId, businessId)));
    if (j) await db.insert(s.repairStatusEvents).values({ businessId, jobId: p.entityId, fromStatus: j.status, toStatus: j.status, note, userId: null });
  } else {
    await db.insert(s.rentalEvents).values({ businessId, rentalId: p.entityId, event: "whatsapp", note, userId: null });
  }
}

/** Runner for `whatsapp_send` (light). Throws on a retryable failure so the job system backs off and tries again. */
export async function whatsappSendJob(job: JobRow): Promise<{ done: true; result?: unknown }> {
  const p = job.payload as unknown as WaPayload;
  // the runner hands over the raw claim_jobs() row (snake_case columns); a drizzle row is camelCase
  const raw = job as unknown as Record<string, unknown>;
  const businessId = Number(raw.businessId ?? raw.business_id);
  const attempts = Number(raw.attempts ?? 1), maxAttempts = Number(raw.maxAttempts ?? raw.max_attempts ?? MAX_ATTEMPTS);
  if (!businessId || !p?.to || !(WA_EVENTS as readonly string[]).includes(p.event)) return { done: true, result: { skipped: "bad payload" } };
  const db = (await getDb()) as unknown as Tx;
  const [b] = await db.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, businessId));
  const settings = (b?.settings ?? null) as Record<string, unknown> | null;
  // switched off (or the event) after the job was queued: drop it quietly
  if (!waEventOn(settings, p.event)) return { done: true, result: { skipped: "off" } };
  const w = whatsappSettings(settings);
  let token: string;
  try { token = await open(w.accessToken!); } catch {
    await onTimeline(db, businessId, p, `WhatsApp not sent (${WA_EVENT_LABEL[p.event]}): the saved access token can't be read on this install — save it again in Settings › Messaging`);
    return { done: true, result: { error: "token unreadable" } };
  }
  const r = await sendTemplate({ phoneNumberId: w.phoneNumberId, token, to: p.to, template: p.template, language: p.language, params: p.params ?? [] });
  if (r.ok) {
    await onTimeline(db, businessId, p, `WhatsApp sent to ${p.to}: ${WA_EVENT_LABEL[p.event]}`);
    return { done: true, result: { messageId: r.messageId } };
  }
  if (r.retry && attempts < maxAttempts) throw new Error(r.error);
  await onTimeline(db, businessId, p, `WhatsApp not sent (${WA_EVENT_LABEL[p.event]}): ${r.error.slice(0, 300)}`);
  if (r.retry) throw new Error(r.error); // last attempt: the job ends as failed
  return { done: true, result: { error: r.error, status: r.status } };
}

// ───────────────────────────── settings ─────────────────────────────
export type WaSettingsInput = {
  enabled: boolean; phoneNumberId: string; accessToken: string; clearToken: boolean; language: string; countryCode: string; linkBase: string;
  events: Record<string, { on: boolean; template: string }>;
};

/** What the settings screen may see: everything but the token (only whether one is saved). */
export function whatsappSettingsView(settings: unknown) {
  const { accessToken, ...rest } = whatsappSettings(settings as Record<string, unknown> | null);
  return { ...rest, hasToken: !!accessToken };
}

/** Save Settings › Messaging (merged into businesses.settings.whatsapp). A blank token keeps the saved one. */
export async function saveWhatsappSettings(tx: Tx, session: Session, input: WaSettingsInput) {
  const bid = session.business!.id;
  const [b] = await tx.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bid)).for("update");
  const cur = whatsappSettings((b?.settings ?? null) as Record<string, unknown> | null);
  let token = input.clearToken ? null : cur.accessToken;
  if (input.accessToken.trim()) {
    try { token = await seal(input.accessToken.trim()); } catch { throw new AppError("The token can't be saved on this install (no encryption key, DB_CRED_KEY)", "accessToken"); }
  }
  const linkBaseIn = input.linkBase.trim().replace(/\/+$/, "");
  if (linkBaseIn && !/^https?:\/\/[^\s/]+/.test(linkBaseIn)) throw new AppError("Type the full address, like https://shop.example.com", "linkBase");
  const value = whatsappSettings({ whatsapp: { ...input, linkBase: linkBaseIn, accessToken: token } });
  if (value.enabled && !value.phoneNumberId) throw new AppError("Enter the phone number ID from Meta", "phoneNumberId");
  if (value.enabled && !value.accessToken) throw new AppError("Enter the access token", "accessToken");
  if (value.enabled && !linkBase(value) && WA_EVENTS.some((e) => value.events[e].on && e !== "repair_delivered")) throw new AppError("Enter the app's public address — the messages carry a link", "linkBase");
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{whatsapp}', ${JSON.stringify(value)}::jsonb), updated_at = now() where id = ${bid}`);
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "business", entityId: bid, action: "whatsapp_settings",
    changes: { enabled: value.enabled, events: WA_EVENTS.filter((e) => value.events[e].on), tokenChanged: token !== cur.accessToken } });
  return whatsappSettingsView({ whatsapp: value });
}

/** "Send test message": one template straight away with the saved number ID and token (hello_world needs no variables). */
export async function sendTestMessage(session: Session, input: { to: string; template: string; language: string }) {
  const db = (await getDb()) as unknown as Tx;
  const bid = session.business!.id;
  const [b] = await db.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bid));
  const w = whatsappSettings((b?.settings ?? null) as Record<string, unknown> | null);
  if (!w.phoneNumberId || !w.accessToken) throw new AppError("Save the phone number ID and the access token first");
  const to = waRecipient(input.to, businessCountry(session.business), w.countryCode);
  if (!to) throw new AppError("Type the mobile number to send the test to", "to");
  let token: string;
  try { token = await open(w.accessToken); } catch { throw new AppError("The saved token can't be read on this install — enter it again and save", "accessToken"); }
  const r = await sendTemplate({ phoneNumberId: w.phoneNumberId, token, to, template: input.template || "hello_world", language: input.language || "en_US", params: [] });
  await db.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "business", entityId: bid, action: "whatsapp_test", changes: { to, template: input.template, ok: r.ok, error: r.ok ? null : r.error } });
  if (!r.ok) throw new AppError(`WhatsApp said: ${r.error}`);
  return { to, messageId: r.messageId };
}
