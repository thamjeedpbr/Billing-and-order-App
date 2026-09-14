import { runLightJobs } from "@/lib/jobs/queue";

// Light job runner (docs/12 §4). Triggered by the Worker `scheduled()` handler (see worker.ts) or manually with the secret.
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  if (req.headers.get("authorization") !== `Bearer ${process.env.JOB_RUNNER_SECRET}`) return new Response("forbidden", { status: 403 });
  const ran = await runLightJobs();
  return Response.json({ ran });
}
