import { sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db/client";
import { stockDrift } from "@/lib/services/stock";
import { documentTotalsDrift } from "@/lib/services/doc-check";
import { logEvent } from "@/lib/db/log";
import { ZatcaPacer } from "@/lib/zatca/pace";

// docs/12 — producer API. Detects a Cloudflare Queue binding when present (paid tier); otherwise inserts into `jobs`.
export type JobClass = "light" | "heavy";
export const JOB_REGISTRY: Record<string, { class: JobClass; handler: (job: typeof schema.jobs.$inferSelect) => Promise<{ done: true; result?: unknown } | { done: false; progress: Record<string, unknown> }> }> = {
  mark_overdue: { class: "light", handler: async () => ({ done: true }) },            // Phase 1: update documents past due_date
  purge_old_rows: { class: "light", handler: async () => ({ done: true }) },
  daily_summary_refresh: { class: "light", handler: async () => ({ done: true }) },
  stock_drift_check: { class: "light", handler: async () => ({ done: true, result: await stockDriftCheck() }) },
  rental_daily: { class: "light", handler: async () => ({ done: true, result: await rentalDaily() }) },
  repair_daily: { class: "light", handler: async () => ({ done: true, result: await repairDaily() }) },
  // docs/32 §6: papers / dates coming up for staff — one email per business to whoever gets HR reminders
  hrm_daily: { class: "light", handler: async () => ({ done: true, result: await hrmDaily() }) },
  // modules/accounting.md §Fixed assets: every finished month of depreciation not posted yet
  depreciation_daily: { class: "light", handler: async () => ({ done: true, result: await depreciationDaily() }) },
  // docs/26: old AI tool-call rows, used sign-in codes, AI apps that never signed in — control database only
  ai_prune: { class: "light", handler: async () => ({ done: true, result: await (await import("@/lib/mcp/prune")).pruneAi() }) },
  // docs/27 §6: old shop-front sign-in codes and signed-out customer sessions — the control database and each own database
  // docs/29 §5a: every database's size against its limit; log databases (and log lines in main databases) trimmed — control only
  db_size_check: { class: "light", handler: async () => ({ done: true, result: await (await import("@/lib/services/db-size")).checkDatabaseSizes() }) },
  store_prune: { class: "light", handler: async () => ({ done: true, result: await (await import("@/lib/store/prune")).pruneStore() }) },
  // docs/29 §5a + docs/18 §B3a: synced changes every reader has, resolved sync conflicts, finished jobs / print / scale
  // sends and store API errors — every database (a PC's too, from its desktop shell)
  db_housekeep: { class: "light", handler: async () => ({ done: true, result: await dbHousekeep() }) },
  // WhatsApp Cloud API auto-messages (services/whatsapp.ts): queued inside the record's transaction, retried with back-off
  // docs/30 §4: video uploads that never finished are marked failed (daily)
  video_housekeep: { class: "light", handler: async () => ({ done: true, result: await (await import("@/lib/services/video")).videoHousekeep(await getDb()) }) },
  whatsapp_send: { class: "light", handler: async (job) => (await import("@/lib/services/whatsapp")).whatsappSendJob(job) },
  // docs/31 §B3 — a file in a WhatsApp chat, copied from the provider into the business's store once
  whatsapp_media: { class: "light", handler: async (job) => (await import("@/lib/services/whatsapp-inbox")).waMediaJob(job) },
  // docs/12 §6a — platform email (welcome, plan reminders); a failure retries with back-off
  mail_send: { class: "light", handler: async (job) => (await import("@/lib/mail/send")).mailSendJob(job) },
  // docs/12 §6b — after a change of file store: copy the owner's files from the store before, a slice per run
  storage_copy: { class: "light", handler: async (job) => (await import("@/lib/files/manage")).storageCopyJob(job) },
  // docs/12 §6c — every business's data to its store each night (and "Back up now"); old copies deleted
  backup_daily: { class: "light", handler: async (job) => (await import("@/lib/services/backups")).backupDailyJob(job) },
  // docs/31 §A5 — the main database itself, to every place set in Super admin › Storage
  backup_platform: { class: "light", handler: async (job) => (await import("@/lib/services/platform-backup")).platformBackupJob(job) },
  backup_now: { class: "light", handler: async (job) => (await import("@/lib/services/backups")).backupNowJob(job) },
  backup_check: { class: "light", handler: async (job) => (await import("@/lib/services/backups")).backupCheckJob(job) },
  subscription_reminders: { class: "light", handler: async () => ({ done: true, result: await (await import("@/lib/services/mail-notices")).subscriptionReminders() }) },
  // docs/27 §7d: ask Razorpay to refund an online payment (the refund row is already in the books), retried with back-off
  razorpay_refund: { class: "light", handler: async (job) => (await import("@/lib/services/online-pay")).razorpayRefundJob(job) },
  // docs/41 §5: a table's order that was to be paid online and wasn't is dropped, after asking Razorpay once more
  qr_unpaid: { class: "light", handler: async (job) => (await import("@/lib/services/qr-order")).dropUnpaidJob(job) },
  // docs/41 §8: an offer to the guests who agreed, now or at its time, a slice per run
  offer_send: { class: "light", handler: async (job) => (await import("@/lib/services/offers")).offerSendJob(job) },
  // Saudi Arabia, ZATCA Phase 2 (services/zatca.ts): report a signed simplified bill / clear a standard one, retried with back-off
  zatca_submit: { class: "light", handler: async (job) => (await import("@/lib/services/zatca")).zatcaSubmitJob(job) },
  // docs/36 M1 (services/zatca-watch.ts), hourly: email the owner once per ZATCA problem; its tick is also the Monitor's "background run" (M5)
  zatca_watch: { class: "light", handler: async () => ({ done: true, result: await zatcaWatchRun() }) },
  // UAE (services/asp.ts): a B2B bill's PINT AE XML to the business's Accredited Service Provider, retried with back-off
  asp_send: { class: "light", handler: async (job) => (await import("@/lib/services/asp")).aspSendJob(job) },
};

/** The businesses the daily and hourly work is for: active, and not closed here for a move to their shop PC (docs/40). */
const OPEN = sql`${schema.businesses.isActive} and not exists (select 1 from sync_closed c where c.business_id = ${schema.businesses.id})`;

/**
 * Hourly (enqueued by /api/cron): rental maintenance holds that start put the unit under maintenance, holds that end put
 * it back in stock, and monthly rentals still out get their automatic interim bill (modules/rental.md). Only businesses
 * with the rental module on; one failing never stops the rest.
 */
async function rentalDaily() {
  const { rentalDailyTx } = await import("@/lib/services/rental-extras");
  const db = await getDb();
  const done: Record<number, unknown> = {};
  for (const b of await db.select({ id: schema.businesses.id, mods: schema.businesses.enabledModules, settings: schema.businesses.settings, currencySymbol: schema.businesses.currencySymbol, timeZone: schema.businesses.timeZone, countryId: schema.businesses.countryId }).from(schema.businesses).where(OPEN)) {
    if (!(b.mods as Record<string, boolean> | null)?.rental) continue;
    try { done[b.id] = await db.transaction((tx) => rentalDailyTx(tx, b.id)); } catch (e) { done[b.id] = { error: e instanceof Error ? e.message : String(e) }; }
    // due-back / overdue WhatsApp messages (only when switched on in Settings › Messaging)
    try { await db.transaction(async (tx) => (await import("@/lib/services/whatsapp")).whatsappRentalScan(tx, b)); } catch (e) { console.error("whatsapp rental scan", { businessId: b.id, error: e instanceof Error ? e.message : String(e) }); }
  }
  return done;
}

/**
 * Once a day (enqueued by /api/cron): the "repair warranty ending" WhatsApp reminder (services/whatsapp.ts). Only
 * businesses with the repair module on; a no-op while the event is off in Settings › Messaging. One failing never stops the rest.
 */
async function repairDaily() {
  const db = await getDb();
  const done: Record<number, unknown> = {};
  for (const b of await db.select({ id: schema.businesses.id, mods: schema.businesses.enabledModules, settings: schema.businesses.settings, currencySymbol: schema.businesses.currencySymbol, timeZone: schema.businesses.timeZone, countryId: schema.businesses.countryId }).from(schema.businesses).where(OPEN)) {
    if (!(b.mods as Record<string, boolean> | null)?.repair) continue;
    try { done[b.id] = await db.transaction(async (tx) => (await import("@/lib/services/whatsapp")).whatsappRepairWarrantyScan(tx, b)); } catch (e) { done[b.id] = { error: e instanceof Error ? e.message : String(e) }; }
  }
  return done;
}

/**
 * Once a day (enqueued by /api/cron): staff papers expiring, contracts / probation ending, reminders due (docs/32 §6).
 * Each alert is sent once per stage (30 days, 7 days, expired / today) — the stage is marked on the row in the same
 * transaction. Only businesses with the HR module on; one failing never stops the rest.
 */
async function hrmDaily() {
  const { hrDigestTx, digestMail } = await import("@/lib/services/hrm");
  const { appUrl } = await import("@/lib/services/mail-notices");
  const { withBusiness } = await import("@/lib/db/tenant");
  const db = await getDb();
  const done: Record<number, unknown> = {};
  for (const b of await db.select({ id: schema.businesses.id, name: schema.businesses.name, mods: schema.businesses.enabledModules, timeZone: schema.businesses.timeZone }).from(schema.businesses).where(OPEN)) {
    if (!(b.mods as Record<string, boolean> | null)?.hrm) continue;
    try {
      done[b.id] = await db.transaction(async (tx) => {
        const d = await hrDigestTx(tx, b);
        if (!d.alerts.length) return { alerts: 0 };
        const m = digestMail(b.name, d.alerts, appUrl());
        const day = new Date().toISOString().slice(0, 10);
        // platform email is sent from the control database's queue, like the plan reminders (mail-notices.ts)
        for (const r of d.to) await withBusiness(null, () => enqueue("mail_send", { to: r.email, toName: r.name, ...m }, { businessId: b.id, idempotencyKey: `hrm_digest:${b.id}:${day}:${r.email}` }));
        return { alerts: d.alerts.length, sent: d.to.length };
      });
    } catch (e) { done[b.id] = { error: e instanceof Error ? e.message : String(e) }; }
  }
  return done;
}

/** Daily (enqueued by /api/cron): depreciation of the months that ended. One business failing never stops the rest. */
async function depreciationDaily() {
  const { postDepreciationTx } = await import("@/lib/services/fixed-assets");
  const db = await getDb();
  const done: Record<number, unknown> = {};
  for (const b of await db.select({ id: schema.businesses.id }).from(schema.businesses).where(OPEN)) {
    try { const r = await db.transaction((tx) => postDepreciationTx(tx, b.id)); if (r.months) done[b.id] = r; } catch (e) {
      done[b.id] = { error: e instanceof Error ? e.message : String(e) };
      console.error("depreciation", { businessId: b.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return done;
}

/** docs/36 M1: the ZATCA watch; the email goes out from the control database's queue, like the HR digest. */
async function zatcaWatchRun() {
  const { zatcaWatch } = await import("@/lib/services/zatca-watch");
  const { appUrl } = await import("@/lib/services/mail-notices");
  const { withBusiness } = await import("@/lib/db/tenant");
  return zatcaWatch(async (businessId, to, mail, batch) => {
    const h = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(batch)))).slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
    await withBusiness(null, () => enqueue("mail_send", { to: to.email, toName: to.name, ...mail }, { businessId, idempotencyKey: `zatca_watch:${businessId}:${h}:${to.email}` }));
  }, appUrl());
}

/**
 * Nightly ledger check (docs/06 §stock, enqueued once a day by /api/cron): level = Σ movements = Σ batches per
 * variation + location, and every bill's header adds up (doc-check.ts). Report only — a drifted level is evidence of an edit outside the engine, and overwriting it
 * (stock.ts recomputeLevels) would hide that and leave the batches wrong. Drift goes to audit_logs and the Worker log.
 */
async function stockDriftCheck() {
  const db = await getDb();
  const drift: Record<number, number> = {};
  for (const b of await db.select({ id: schema.businesses.id }).from(schema.businesses).where(OPEN)) {
    // bills whose header figures don't add up (review M8) — same report-only rule
    const docs = await documentTotalsDrift(db, b.id);
    if (docs.length) {
      await logEvent(db, { businessId: b.id, entity: "documents", entityId: b.id, action: "totals_drift_detected", changes: { rows: docs.slice(0, 200) } });
      console.error("document totals drift", { businessId: b.id, rows: docs.length });
    }
    const rows = await stockDrift(db, b.id);
    if (!rows.length) continue;
    drift[b.id] = rows.length;
    await logEvent(db, { businessId: b.id, entity: "stock_levels", entityId: b.id, action: "drift_detected", changes: { rows: rows.slice(0, 200) } });
    console.error("stock drift", { businessId: b.id, rows: rows.length });
  }
  return drift;
}

export async function enqueue(kind: keyof typeof JOB_REGISTRY | string, payload: Record<string, unknown> = {}, opts: { businessId?: number; priority?: number; runAfter?: Date; idempotencyKey?: string; userId?: number } = {}) {
  const cls = JOB_REGISTRY[kind]?.class ?? "heavy";
  const db = await getDb();
  await db.insert(schema.jobs).values({
    kind, class: cls, payload, businessId: opts.businessId, priority: opts.priority ?? 5,
    runAfter: opts.runAfter, idempotencyKey: opts.idempotencyKey, createdBy: opts.userId,
  }).onConflictDoNothing();
}

/** Claim + run up to N light jobs (called from the Worker cron every minute). */
export async function runLightJobs(worker = "cf-cron", limit = 5) {
  const db = await getDb();
  // a job whose run was cut off (an instance restarted during a deploy, a timeout) stays 'running' with its lock: after
  // 10 minutes it goes back to the queue (or to 'failed' once out of attempts) instead of waiting forever
  // (so a job runs at least once, not exactly once: the refund, ZATCA and ASP jobs check what was already sent before
  // sending; a WhatsApp message cut off between Meta's yes and our 'done' goes out a second time)
  await db.execute(sql`select release_stuck_jobs()`).catch((e) => console.error("release_stuck_jobs", e instanceof Error ? e.message : e));
  const claimed = await db.execute<typeof schema.jobs.$inferSelect>(sql`select * from claim_jobs('light', ${worker}, ${limit}, 120)`);
  // ZATCA sends: one at a time with a pause; after a 429 the rest wait for the next run, their attempt not counted
  const zatca = new ZatcaPacer();
  for (const job of claimed) {
    const def = JOB_REGISTRY[job.kind];
    if (job.kind === "zatca_submit" && !(await zatca.next())) {
      await db.execute(sql`update jobs set status='queued', attempts = greatest(attempts - 1, 0), run_after = now() + interval '1 minute',
        locked_at=null, locked_by=null where id=${job.id}`);
      continue;
    }
    try {
      if (!def) throw new Error(`unknown job kind ${job.kind}`);
      const out = await def.handler(job);
      if (out.done) await db.execute(sql`update jobs set status='done', result=${JSON.stringify(out.result ?? null)}::jsonb, finished_at=now() where id=${job.id}`);
      else await db.execute(sql`update jobs set status='queued', progress=${JSON.stringify(out.progress)}::jsonb, locked_at=null, locked_by=null where id=${job.id}`);
    } catch (e) {
      zatca.saw(e);
      const msg = e instanceof Error ? e.message : String(e);
      await db.execute(sql`update jobs set status = case when attempts >= max_attempts then 'failed' else 'queued' end,
        run_after = now() + (interval '30 seconds' * power(2, attempts)), last_error=${msg}, locked_at=null, locked_by=null where id=${job.id}`);
    }
  }
  return claimed.length;
}

async function dbHousekeep() {
  const sync = await (await import("@/lib/sync/prune")).pruneSync((await getDb()).$client);
  const cleanup = await (await import("@/lib/services/db-cleanup")).nightlyCleanup();
  return { sync, cleanup };
}
