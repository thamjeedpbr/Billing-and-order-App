import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { CERT_WARN_DAYS, MISSING_SQL } from "./zatca";
import { OVERDUE_HOURS, WAITING_FOR_ITS_TIME, zatcaDevices, type Range } from "./zatca-monitor";

/**
 * docs/36 Phase D — monitoring (mock-up docs/mockups/zatca-phase-d.html):
 * M2 the 24-hour clock, M3 bills per day, M4 answer time and success per device, M5 the sending queue,
 * M1 the hourly watch that emails the owner once per problem, M6 the platform overview for Super admin.
 */

import { DUE_SOON_HOURS, REPORT_LIMIT_HOURS } from "@/lib/zatca/deadline";
export { DUE_SOON_HOURS, REPORT_LIMIT_HOURS, hoursLeft } from "@/lib/zatca/deadline";
/** The hourly background run counts as stopped when its last tick is older than this. */
export const QUEUE_STALE_HOURS = 2;

const inRange = (r: Range, tz: string, col = sql`z.created_at`) => sql`${r.from ? sql`(${col} at time zone ${tz})::date >= ${r.from}::date` : sql`true`} and ${r.to ? sql`(${col} at time zone ${tz})::date <= ${r.to}::date` : sql`true`}`;

/** M2: B2C bills still to send with fewer than DUE_SOON_HOURS left (including late ones), and those already late. */
export async function zatcaDeadline(businessId: number) {
  const db = await getDb();
  const [r] = await db.execute<{ due_soon: number; late: number }>(sql`
    select count(*) filter (where z.created_at < now() - make_interval(hours => ${REPORT_LIMIT_HOURS - DUE_SOON_HOURS}))::int as due_soon,
           count(*) filter (where z.created_at < now() - make_interval(hours => ${REPORT_LIMIT_HOURS}))::int as late
      from zatca_documents z where z.business_id = ${businessId} and z.kind = 'simplified' and z.status in ('pending', 'error')`);
  return { dueSoon: r?.due_soon ?? 0, late: r?.late ?? 0 };
}

export type TrendDay = { day: string; accepted: number; warning: number; rejected: number; waiting: number; ms: number | null };

/** M3: bills signed per day in the range by where they stand now, and ZATCA's average answer time that day. */
export async function zatcaTrend(businessId: number, r: Range, tz: string): Promise<TrendDay[]> {
  const db = await getDb();
  const rows = await db.execute<{ day: string; accepted: number; warning: number; rejected: number; waiting: number }>(sql`
    select to_char((z.created_at at time zone ${tz})::date, 'YYYY-MM-DD') as day,
           count(*) filter (where z.status in ('reported', 'cleared'))::int as accepted, count(*) filter (where z.status = 'warning')::int as warning,
           count(*) filter (where z.status = 'rejected')::int as rejected, count(*) filter (where z.status in ('pending', 'error'))::int as waiting
      from zatca_documents z where z.business_id = ${businessId} and ${inRange(r, tz)} group by 1 order by 1`);
  const ms = await db.execute<{ day: string; ms: number }>(sql`
    select to_char((a.at at time zone ${tz})::date, 'YYYY-MM-DD') as day, round(avg(a.ms))::int as ms
      from zatca_attempts a where a.business_id = ${businessId} and a.ms is not null and ${inRange(r, tz, sql`a.at`)} group by 1`);
  const byDay = new Map(ms.map((m) => [m.day, m.ms]));
  return rows.map((x) => ({ ...x, ms: byDay.get(x.day) ?? null }));
}

export type DeviceLink = { unit_id: number; sends24: number; ok24: number; avg_ms: number | null; avg_ms7: number | null };

/** M4: per device — sends in the last 24 h and how many ZATCA answered (accepted or with a bill problem), average answer time. */
export async function zatcaDeviceLinks(businessId: number): Promise<Map<number, DeviceLink>> {
  const db = await getDb();
  const rows = await db.execute<DeviceLink>(sql`
    select z.unit_id::int,
           count(*) filter (where a.at > now() - interval '24 hours')::int as sends24,
           -- "got through": ZATCA answered about the bill (accepted, warning or rejected), not a link failure
           count(*) filter (where a.at > now() - interval '24 hours' and a.http between 200 and 499 and a.http not in (401, 403, 429))::int as ok24,
           round(avg(a.ms) filter (where a.at > now() - interval '24 hours'))::int as avg_ms,
           round(avg(a.ms))::int as avg_ms7
      from zatca_attempts a join zatca_documents z on z.document_id = a.document_id
     where a.business_id = ${businessId} and a.at > now() - interval '7 days'
     group by 1`);
  return new Map(rows.map((r) => [r.unit_id, r]));
}

export type QueueHealth = { queued: number; oldestMinutes: number | null; stuck: number; failed7: number; lastTick: Date | null; stale: boolean; agoMinutes: number | null;
  /** waiting for the business's send time (Settings › ZATCA › When bills are sent), never tried yet */ scheduled: number; nextAt: Date | null };

/** M5: the zatca_submit jobs and when the hourly background run last ran (its `zatca_watch` tick). */
export async function zatcaQueueHealth(businessId: number): Promise<QueueHealth> {
  const db = await getDb();
  const [q] = await db.execute<{ queued: number; oldest: number | null; stuck: number; failed7: number; tick: Date | null; scheduled: number; next_at: Date | string | null }>(sql`
    select count(*) filter (where j.status = 'queued')::int as queued,
           (extract(epoch from now() - min(j.run_after) filter (where j.status = 'queued' and j.run_after < now())) / 60)::float as oldest,
           count(*) filter (where j.status = 'running' and j.locked_at < now() - interval '10 minutes')::int as stuck,
           count(*) filter (where j.status = 'failed' and coalesce(j.finished_at, j.created_at) > now() - interval '7 days')::int as failed7,
           (select max(t.created_at) from jobs t where t.kind = 'zatca_watch') as tick,
           count(*) filter (where j.status = 'queued' and j.attempts = 0 and j.run_after > now())::int as scheduled,
           min(j.run_after) filter (where j.status = 'queued' and j.attempts = 0 and j.run_after > now()) as next_at
      from jobs j where j.kind = 'zatca_submit' and j.business_id = ${businessId}`);
  const lastTick = q?.tick ? new Date(q.tick) : null;
  return {
    queued: q?.queued ?? 0, oldestMinutes: q?.oldest != null ? Math.max(0, Math.floor(q.oldest)) : null, stuck: q?.stuck ?? 0, failed7: q?.failed7 ?? 0,
    lastTick, stale: !lastTick || Date.now() - lastTick.getTime() > QUEUE_STALE_HOURS * 3_600_000,
    agoMinutes: lastTick ? Math.max(0, Math.round((Date.now() - lastTick.getTime()) / 60_000)) : null,
    scheduled: q?.scheduled ?? 0, nextAt: q?.next_at ? new Date(q.next_at) : null,
  };
}

// ── M1: the hourly watch ──────────────────────────────────────────────────────────────────────────────────

export type WatchItem = { key: string; text: string; severity: "red" | "blue" };

/** The problems to tell the owner about now, each with a key that names it (so it is sent once). Live devices only. */
export async function zatcaWatchItems(businessId: number, tz: string, now = new Date()): Promise<WatchItem[]> {
  const db = await getDb();
  const items: WatchItem[] = [];
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const live = sql`exists (select 1 from zatca_units u where u.id = z.unit_id and u.env = 'production')`;
  const rejected = await db.execute<{ document_id: number; uuid: string; doc_no: string | null; msg: string | null }>(sql`
    select z.document_id::int, z.uuid::text, d.doc_no, z.errors->>0 as msg from zatca_documents z join documents d on d.id = z.document_id
     where z.business_id = ${businessId} and z.status = 'rejected' and coalesce(z.updated_at, z.created_at) > now() - interval '7 days' and ${live} order by z.document_id limit 50`);
  for (const r of rejected) items.push({ key: `rejected:${r.document_id}:${r.uuid}`, severity: "red",
    text: `${r.doc_no ?? `Bill ${r.document_id}`} was rejected by ZATCA${r.msg ? ` (${r.msg.slice(0, 140)})` : ""}. It is not a valid tax invoice until billed again.` });
  const [c] = await db.execute<{ overdue: number; late: number; b2b: number }>(sql`
    select count(*) filter (where z.kind = 'simplified' and z.status in ('pending', 'error') and z.created_at < now() - make_interval(hours => ${OVERDUE_HOURS})
             and not ${WAITING_FOR_ITS_TIME})::int as overdue,
           count(*) filter (where z.kind = 'simplified' and z.status in ('pending', 'error') and z.created_at < now() - make_interval(hours => ${REPORT_LIMIT_HOURS}))::int as late,
           count(*) filter (where z.kind = 'standard' and z.cleared_xml is null and z.status in ('pending', 'error') and z.created_at < now() - interval '1 hour'
                              and not ${WAITING_FOR_ITS_TIME})::int as b2b
      from zatca_documents z where z.business_id = ${businessId} and ${live}`);
  if (c?.overdue) items.push({ key: `overdue:${day}`, severity: "red",
    text: `${c.overdue} B2C bill${c.overdue === 1 ? " is" : "s are"} waiting more than ${OVERDUE_HOURS} hours${c.late ? ` (${c.late} past the 24-hour limit)` : ""} — ZATCA's limit is 24 hours after the sale.` });
  if (c?.b2b) items.push({ key: `b2b:${day}`, severity: "red", text: `${c.b2b} B2B invoice${c.b2b === 1 ? " is" : "s are"} not cleared yet — don't hand ${c.b2b === 1 ? "it" : "them"} to the buyer until ZATCA clears ${c.b2b === 1 ? "it" : "them"}.` });
  const [miss] = await db.execute<{ n: number }>(sql`select count(*)::int as n from documents d where ${MISSING_SQL(businessId)}`);
  if (miss?.n) items.push({ key: `notsigned:${day}`, severity: "red", text: `${miss.n} bill${miss.n === 1 ? " is" : "s are"} not signed for ZATCA.` });
  for (const d of await zatcaDevices(businessId, { from: "", to: "" }, tz)) {
    if (d.status !== "active" || d.env !== "production") continue;
    const where = `${d.common_name} (${d.shop ?? "whole business"})`;
    if (d.health === "failing" && d.down_since) items.push({ key: `failing:${d.id}:${new Date(d.down_since).getTime()}`, severity: "red",
      text: `${where} can't reach ZATCA${d.down_http ? ` — HTTP ${d.down_http}` : ""}${d.down_http === 401 ? " (certificate refused)" : ""}. ${d.waiting} bill${d.waiting === 1 ? "" : "s"} waiting.` });
    if (d.certDays != null && d.certDays <= CERT_WARN_DAYS && d.cert_expires_at) {
      const stage = d.certDays < 0 ? "expired" : d.certDays <= 7 ? "7" : "30";
      items.push({ key: `cert:${d.id}:${new Date(d.cert_expires_at).getTime()}:${stage}`, severity: d.certDays <= 7 ? "red" : "blue",
        text: `The certificate of ${where} ${d.certDays < 0 ? "has run out — its bills can't be sent" : `runs out in ${d.certDays} day${d.certDays === 1 ? "" : "s"}`}. Renew it in Settings › ZATCA › Devices & setup.` });
    }
  }
  return items;
}

const esc = (v: string) => v.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);

export function watchMail(businessName: string, items: WatchItem[], appUrl: string) {
  const red = items.filter((i) => i.severity === "red").length;
  const text = [`ZATCA e-invoicing — ${businessName}:`, "", ...items.map((i) => `• ${i.text}`), "", `Open: ${appUrl}/settings/zatca`].join("\n");
  const html = `<p>ZATCA e-invoicing — <b>${esc(businessName)}</b>:</p><ul>${items.map((i) => `<li${i.severity === "red" ? ' style="color:#b42318"' : ""}>${esc(i.text)}</li>`).join("")}</ul><p><a href="${esc(appUrl)}/settings/zatca">Open the ZATCA monitor</a></p>`;
  return { subject: `ZATCA: ${red ? `${red} problem${red === 1 ? "" : "s"}` : `${items.length} notice${items.length === 1 ? "" : "s"}`} — ${businessName}`, text, html };
}

/** Who is told: the business's system-role users and anyone with Settings › Business, signed in with an email. */
async function watchRecipients(businessId: number) {
  const db = await getDb();
  return [...await db.execute<{ email: string; name: string }>(sql`
    select distinct u.email, trim(u.first_name || ' ' || coalesce(u.last_name, '')) as name from users u
     where u.business_id = ${businessId} and u.deleted_at is null and u.is_active and u.allow_login and u.email is not null
       and not exists (select 1 from user_permission_overrides o where o.user_id = u.id and o.permission_key = 'settings.business' and o.effect = 'deny')
       and (exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id and r.is_system)
         or exists (select 1 from user_roles ur join role_permissions rp on rp.role_id = ur.role_id where ur.user_id = u.id and rp.permission_key = 'settings.business')
         or exists (select 1 from user_permission_overrides o where o.user_id = u.id and o.permission_key = 'settings.business' and o.effect = 'allow'))`)];
}

/**
 * M1, once an hour (enqueued by /api/cron, `zatca_watch`): for each business with a live ZATCA device, the problems not
 * told yet are recorded in `zatca_notices` and emailed together to the owner(s). Nobody to tell → nothing recorded, so
 * the first person given the permission gets them. One business failing never stops the rest.
 */
export async function zatcaWatch(send: (businessId: number, to: { email: string; name: string }, mail: { subject: string; text: string; html: string }, key: string) => Promise<void>, appUrl: string) {
  const db = await getDb();
  const out: Record<number, unknown> = {};
  const biz = await db.execute<{ id: number; name: string; time_zone: string | null }>(sql`
    select b.id::int, b.name, b.time_zone from businesses b
     where b.is_active and exists (select 1 from zatca_units u where u.business_id = b.id and u.status = 'active' and u.env = 'production')`);
  for (const b of biz) {
    try {
      const items = await zatcaWatchItems(b.id, b.time_zone || "Asia/Riyadh");
      if (!items.length) { out[b.id] = { items: 0 }; continue; }
      const told = new Set((await db.execute<{ key: string }>(sql`select key from zatca_notices where business_id = ${b.id} and key in (${sql.join(items.map((i) => sql`${i.key}`), sql`, `)})`)).map((r) => r.key));
      const fresh = items.filter((i) => !told.has(i.key));
      if (!fresh.length) { out[b.id] = { items: items.length, fresh: 0 }; continue; }
      const to = await watchRecipients(b.id);
      if (!to.length) { out[b.id] = { items: items.length, fresh: fresh.length, to: 0 }; continue; }
      const mail = watchMail(b.name, fresh, appUrl);
      const batch = fresh.map((i) => i.key).sort().join("|");
      // record first: a mail job that fails retries on its own; a crash after this loses one email, never sends twice an hour
      for (const i of fresh) await db.execute(sql`insert into zatca_notices (business_id, key) values (${b.id}, ${i.key}) on conflict do nothing`);
      for (const r of to) await send(b.id, r, mail, batch);
      out[b.id] = { items: items.length, fresh: fresh.length, to: to.length };
    } catch (e) { out[b.id] = { error: e instanceof Error ? e.message : String(e) }; }
  }
  return out;
}

// ── M6: the platform overview ────────────────────────────────────────────────────────────────────────────

export type PlatformZatcaRow = {
  business_id: number; name: string; devices: number; live: number; failing: number; waiting: number; oldest_hours: number | null; late: number;
  rejected30: number; certs: Array<{ device: string; days: number }>; last_tick: Date | null; queue_failed: number;
};

/** One business's figures for Super admin › ZATCA, read in the database where the business lives. */
export async function zatcaPlatformRows(): Promise<PlatformZatcaRow[]> {
  const db = await getDb();
  const rows = await db.execute<Omit<PlatformZatcaRow, "certs" | "failing"> & { certs: Array<{ device: string; days: number }> | null }>(sql`
    select b.id::int as business_id, b.name,
           (select count(*) from zatca_units u where u.business_id = b.id and u.status = 'active')::int as devices,
           (select count(*) from zatca_units u where u.business_id = b.id and u.status = 'active' and u.env = 'production')::int as live,
           (select count(*) from zatca_documents z where z.business_id = b.id and z.status in ('pending', 'error'))::int as waiting,
           (select extract(epoch from now() - min(z.created_at)) / 3600 from zatca_documents z where z.business_id = b.id and z.status in ('pending', 'error'))::float as oldest_hours,
           (select count(*) from zatca_documents z where z.business_id = b.id and z.kind = 'simplified' and z.status in ('pending', 'error') and z.created_at < now() - interval '24 hours')::int as late,
           (select count(*) from zatca_documents z where z.business_id = b.id and z.status = 'rejected' and coalesce(z.updated_at, z.created_at) > now() - interval '30 days')::int as rejected30,
           (select jsonb_agg(jsonb_build_object('device', u.common_name, 'days', floor(extract(epoch from u.cert_expires_at - now()) / 86400)::int))
              from zatca_units u where u.business_id = b.id and u.status = 'active' and u.cert_expires_at < now() + make_interval(days => ${CERT_WARN_DAYS})) as certs,
           (select max(t.created_at) from jobs t where t.kind = 'zatca_watch') as last_tick,
           (select count(*) from jobs j where j.kind = 'zatca_submit' and j.business_id = b.id and j.status = 'failed' and coalesce(j.finished_at, j.created_at) > now() - interval '7 days')::int as queue_failed
      from businesses b where exists (select 1 from zatca_units u where u.business_id = b.id and u.status = 'active')`);
  const out: PlatformZatcaRow[] = [];
  for (const r of rows) {
    const failing = (await zatcaDevices(r.business_id, { from: "", to: "" }, "UTC")).filter((d) => d.status === "active" && d.health === "failing").length;
    out.push({ ...r, certs: r.certs ?? [], failing });
  }
  return out;
}

/** Worst first: failing / late / rejected / certificates, then by name. */
export const platformScore = (r: PlatformZatcaRow) => r.failing * 1000 + r.late * 100 + (r.rejected30 ? 50 : 0) + (r.certs.some((c) => c.days <= 7) ? 40 : r.certs.length ? 10 : 0) + (r.queue_failed ? 20 : 0) + (r.waiting ? 1 : 0);

/**
 * M6, Super admin › ZATCA: every business with a ZATCA device, from the control database and each business's own
 * database (docs/20 §2). A database that can't be read is listed as such; one never stops the rest.
 */
export async function zatcaPlatformOverview(): Promise<{ rows: PlatformZatcaRow[]; unreadable: number[] }> {
  const { withBusiness } = await import("@/lib/db/tenant");
  const { readyTenants } = await import("./tenants");
  const byId = new Map<number, PlatformZatcaRow>();
  const unreadable: number[] = [];
  for (const r of await withBusiness(null, zatcaPlatformRows)) byId.set(r.business_id, r);
  for (const bid of await readyTenants()) {
    try { for (const r of await withBusiness(bid, zatcaPlatformRows)) if (r.business_id === bid) byId.set(r.business_id, r); } catch { unreadable.push(bid); }
  }
  return { rows: [...byId.values()].sort((a, b) => platformScore(b) - platformScore(a) || a.name.localeCompare(b.name)), unreadable };
}
