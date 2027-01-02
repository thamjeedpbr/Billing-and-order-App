import { z } from "zod";
import { sign, verify } from "@/lib/auth/signing";
import { addressesForServer, reportAddresses } from "@/lib/services/business-addresses";

// Companies' own web addresses (docs/45), for the server's billing-domains timer (deploy/vps/domains-runner.mjs), with
// the same secret as /api/cron. GET: the addresses to serve. POST: which of them work now, or why not.
export const dynamic = "force-dynamic";

async function allowed(req: Request) {
  const secret = process.env.JOB_RUNNER_SECRET;
  const presented = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  return !!secret && !!presented && (await verify("cron", secret, await sign("cron", presented)));
}

export async function GET(req: Request) {
  if (!(await allowed(req))) return new Response("forbidden", { status: 403 });
  return Response.json(await addressesForServer());
}

const report = z.object({ results: z.array(z.object({ host: z.string().max(253), live: z.boolean(), error: z.string().max(2000).nullable() })).max(2000) });
export async function POST(req: Request) {
  if (!(await allowed(req))) return new Response("forbidden", { status: 403 });
  const p = report.safeParse(await req.json().catch(() => null));
  if (!p.success) return new Response("bad request", { status: 400 });
  return Response.json(await reportAddresses(p.data.results));
}
