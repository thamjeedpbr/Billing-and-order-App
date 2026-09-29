import { sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db/client";
import { stockDrift } from "@/lib/services/stock";

// docs/12 — producer API. Detects a Cloudflare Queue binding when present (paid tier); otherwise inserts into `jobs`.
export type JobClass = "light" | "heavy";
export const JOB_REGISTRY: Record<string, { class: JobClass; handler: (job: typeof schema.jobs.$inferSelect) => Promise<{ done: true; result?: unknown } | { done: false; progress: Record<string, unknown> }> }> = {
  mark_overdue: { class: "light", handler: async () => ({ done: true }) },            // Phase 1: update documents past due_date
  purge_old_rows: { class: "light", handler: async () => ({ done: true }) },
  daily_summary_refresh: { class: "light", handler: async () => ({ done: true }) },
  stock_drift_check: { class: "light", handler: async () => ({ done: true, result: await stockDriftCheck() }) },
};

/**
 * Nightly ledger check (docs/06 §stock, enqueued once a day by /api/cron): level = Σ movements = Σ batches per
 * variation + location. Report only — a drifted level is evidence of an edit outside the engine, and overwriting it
 * (stock.ts recomputeLevels) would hide that and leave the batches wrong. Drift goes to audit_logs and the Worker log.
 */
async function stockDriftCheck() {
  const db = await getDb();
  const drift: Record<number, number> = {};
  for (const b of await db.select({ id: schema.businesses.id }).from(schema.businesses).where(sql`${schema.businesses.isActive}`)) {
    const rows = await stockDrift(db, b.id);
    if (!rows.length) continue;
    drift[b.id] = rows.length;
    await db.insert(schema.auditLogs).values({ businessId: b.id, entity: "stock_levels", entityId: b.id, action: "drift_detected", changes: { rows: rows.slice(0, 200) } });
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
  const claimed = await db.execute<typeof schema.jobs.$inferSelect>(sql`select * from claim_jobs('light', ${worker}, ${limit}, 120)`);
  for (const job of claimed) {
    const def = JOB_REGISTRY[job.kind];
    try {
      if (!def) throw new Error(`unknown job kind ${job.kind}`);
      const out = await def.handler(job);
      if (out.done) await db.execute(sql`update jobs set status='done', result=${JSON.stringify(out.result ?? null)}::jsonb, finished_at=now() where id=${job.id}`);
      else await db.execute(sql`update jobs set status='queued', progress=${JSON.stringify(out.progress)}::jsonb, locked_at=null, locked_by=null where id=${job.id}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await db.execute(sql`update jobs set status = case when attempts >= max_attempts then 'failed' else 'queued' end,
        run_after = now() + (interval '30 seconds' * power(2, attempts)), last_error=${msg}, locked_at=null, locked_by=null where id=${job.id}`);
    }
  }
  return claimed.length;
}
