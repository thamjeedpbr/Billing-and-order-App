import { enqueue, runLightJobs } from "@/lib/jobs/queue";
import { sign, verify } from "@/lib/auth/signing";

// Light job runner (docs/12 §4). Triggered by the Worker `scheduled()` handler (see worker.ts) or manually with the secret.
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  // Fail closed: with no secret configured the expected header would be the literal "Bearer undefined".
  const secret = process.env.JOB_RUNNER_SECRET;
  const presented = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || !presented || !(await verify("cron", secret, await sign("cron", presented)))) return new Response("forbidden", { status: 403 });
  // Once a day (the key is the UTC date; later ticks hit the unique key and do nothing).
  await enqueue("stock_drift_check", {}, { idempotencyKey: `stock_drift_check:${new Date().toISOString().slice(0, 10)}` });
  const ran = await runLightJobs();
  return Response.json({ ran });
}
