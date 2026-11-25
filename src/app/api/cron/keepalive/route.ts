import { sign, verify } from "@/lib/auth/signing";
import { pingAllDatabases } from "@/lib/services/keepalive";

// Nightly keep-alive (docs/12 §4): `select 1` on the control, every business and every log database. Started by the
// billing-keepalive timer (deploy/vps) with the same secret as /api/cron; 200 when all answered, 503 when one didn't.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request) {
  const secret = process.env.JOB_RUNNER_SECRET;
  const presented = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || !presented || !(await verify("cron", secret, await sign("cron", presented)))) return new Response("forbidden", { status: 403 });
  const out = await pingAllDatabases();
  for (const r of out.results) if (!r.ok) console.error(`[keepalive] ${r.name}${r.host ? ` (${r.host})` : ""}: ${r.error}`);
  console.log(`[keepalive] ${out.pinged - out.failed}/${out.pinged} databases answered`);
  return Response.json(out, { status: out.ok ? 200 : 503 });
}
