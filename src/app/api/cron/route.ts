import { enqueue, runLightJobs } from "@/lib/jobs/queue";
import { sign, verify } from "@/lib/auth/signing";
import { withBusiness } from "@/lib/db/tenant";
import { readyTenants } from "@/lib/services/tenants";
import { getDb } from "@/lib/db/client";
import { moveWaitingLogs, noteWaiting, prepareLogDatabases } from "@/lib/db/log";

// Light job runner (docs/12 §4). Triggered by the Worker `scheduled()` handler (see worker.ts), by a Vercel cron
// (vercel.json — GET with `Authorization: Bearer $CRON_SECRET`), the desktop shell, or manually with the secret.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Fail closed: with no secret configured the expected header would be the literal "Bearer undefined".
async function allowed(req: Request, secret: string | undefined) {
  const presented = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  return !!secret && !!presented && (await verify("cron", secret, await sign("cron", presented)));
}

export async function POST(req: Request) {
  if (!(await allowed(req, process.env.JOB_RUNNER_SECRET))) return new Response("forbidden", { status: 403 });
  return run();
}
/** Vercel cron: it calls GET with the project's CRON_SECRET. */
export async function GET(req: Request) {
  if (!(await allowed(req, process.env.CRON_SECRET))) return new Response("forbidden", { status: 403 });
  return run();
}

async function run() {
  // Once a day (the key is the UTC date; later ticks hit the unique key and do nothing).
  const tick = async (control = false, home: number | null = null) => {
    if (control) await enqueue("ai_prune", {}, { idempotencyKey: `ai_prune:${new Date().toISOString().slice(0, 10)}` }); // the AI tables live only here
    if (control) await enqueue("subscription_reminders", {}, { idempotencyKey: `subscription_reminders:${new Date().toISOString().slice(0, 10)}` }); // plan-ending emails (docs/12 §6a)
    if (control) await enqueue("db_size_check", {}, { idempotencyKey: `db_size_check:${new Date().toISOString().slice(0, 10)}` }); // sizes and log trims (docs/29 §5a)
    if (control) await (await import("@/lib/services/backups")).queueNightlyBackup(); // tonight's backups (docs/12 §6c)
    await enqueue("store_prune", {}, { idempotencyKey: `store_prune:${new Date().toISOString().slice(0, 10)}` });
    await enqueue("db_housekeep", {}, { idempotencyKey: `db_housekeep:${new Date().toISOString().slice(0, 10)}` }); // synced changes, finished jobs (docs/29 §5a)
    await enqueue("stock_drift_check", {}, { idempotencyKey: `stock_drift_check:${new Date().toISOString().slice(0, 10)}` });
    await enqueue("rental_daily", {}, { idempotencyKey: `rental_daily:${new Date().toISOString().slice(0, 13)}` }); // hourly
    await enqueue("zatca_watch", {}, { idempotencyKey: `zatca_watch:${new Date().toISOString().slice(0, 13)}` }); // hourly: ZATCA problems to the owner (docs/36 M1)
    // every tick: a PC's ZATCA bill still waiting an hour after it was due is sent from here with that PC's login (docs/36 §9)
    await (await import("@/lib/services/zatca-remote")).queueOverduePcBills().catch((e) => console.error("zatca pc bills:", e instanceof Error ? e.message : e));
    await (await import("@/lib/services/push")).tellMissed().catch((e) => console.error("push:", e instanceof Error ? e.message : e)); // messages to phones that no change sent (docs/41 §8)
    await enqueue("repair_daily", {}, { idempotencyKey: `repair_daily:${new Date().toISOString().slice(0, 10)}` }); // daily: warranty-ending reminders
    await enqueue("hrm_daily", {}, { idempotencyKey: `hrm_daily:${new Date().toISOString().slice(0, 10)}` }); // daily: staff papers and dates (docs/32 §6)
    await enqueue("depreciation_daily", {}, { idempotencyKey: `depreciation_daily:${new Date().toISOString().slice(0, 10)}` }); // daily: last month's depreciation (modules/accounting.md)
    await enqueue("video_housekeep", {}, { idempotencyKey: `video_housekeep:${new Date().toISOString().slice(0, 10)}` }); // daily: stalled video uploads (docs/30 §4)
    // a shop PC's backups waiting to be copied off the PC (docs/38) — not on setup D (no backups of its own there)
    if (control && (await import("@/lib/runtime")).isDesktop() && process.env.DESKTOP_SETUP !== "direct") {
      const pb = await import("@/lib/services/pc-backup");
      const bid = await pb.pcBusinessId();
      if (bid) await pb.runUploads(bid).catch((e) => console.error("pc backup:", e instanceof Error ? e.message : e));
    }
    const jobs = await runLightJobs();
    // log lines that waited for an unreachable log database (docs/29 §3)
    const db = await getDb();
    const logs = await moveWaitingLogs(db).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
    await noteWaiting(db, home).catch(() => {}); // for Super admin › Databases
    return { jobs, logs };
  };
  // the control database, then every business with its own database (docs/20 §2) — one failing never stops the rest
  const ran: Record<string, unknown> = { control: await withBusiness(null, () => tick(true)) };
  for (const bid of await readyTenants()) {
    try { ran[bid] = await withBusiness(bid, () => tick(false, bid)); } catch (e) { ran[bid] = { error: e instanceof Error ? e.message : String(e) }; }
  }
  // the coming months' partitions in every log database (docs/29 §2)
  ran.log_databases = await prepareLogDatabases().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
  return Response.json({ ran });
}
