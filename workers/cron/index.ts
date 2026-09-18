/**
 * Standalone cron Worker (docs/12 §4).
 *
 * The app itself is served from Vercel; Cloudflare keeps only the clock. Two reasons it lives here and
 * not in Supabase pg_cron: the keep-alive must be EXTERNAL to the database it wakes (a paused project
 * pauses pg_cron with it), and Vercel Hobby crons cannot run more than once a day.
 *
 * Deploy: pnpm cron:deploy — secret: wrangler secret put JOB_RUNNER_SECRET --config workers/cron/wrangler.jsonc
 */

interface Env {
  APP_URL: string;
  JOB_RUNNER_SECRET: string;
}

const KEEP_ALIVE = "0 21 * * *";

async function keepSupabaseAwake(env: Env) {
  // Free Supabase pauses a project after ~7 days idle; one authenticated-free GET per day is enough.
  const res = await fetch(`${env.APP_URL}/api/health`);
  console.log("keep-alive", res.status, await res.text());
}

async function drainLightJobs(env: Env) {
  if (!env.JOB_RUNNER_SECRET) return console.error("JOB_RUNNER_SECRET is not set — skipping");
  const res = await fetch(`${env.APP_URL}/api/cron`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.JOB_RUNNER_SECRET}` },
  });
  // Only log when something happened or went wrong: a quiet queue should not fill the log.
  const body = await res.text();
  if (!res.ok) console.error("light-jobs", res.status, body);
  else if (!body.includes('"ran":0')) console.log("light-jobs", body);
}

const worker = {
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(event.cron === KEEP_ALIVE ? keepSupabaseAwake(env) : drainLightJobs(env));
  },
};

export default worker;
