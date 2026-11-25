import { requireSuperAdmin } from "@/lib/auth/session";
import { exportLogStream } from "@/lib/services/log-databases";

/** Super admin › Export log: a log database's lines as .csv.gz (docs/29 §5). Owner 0 = the platform log database. */
export const dynamic = "force-dynamic";
export async function GET(_req: Request, { params }: { params: Promise<{ owner: string }> }) {
  try { await requireSuperAdmin(); } catch { return new Response("not found", { status: 404 }); }
  const owner = Number((await params).owner);
  if (!Number.isInteger(owner) || owner < 0) return new Response("bad id", { status: 400 });
  try {
    const stream = await exportLogStream(owner);
    const name = `${owner === 0 ? "platform" : `business-${owner}`}-log-${new Date().toISOString().slice(0, 10)}.csv.gz`;
    return new Response(stream, { headers: { "Content-Type": "application/gzip", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" } });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Export failed", { status: 409 });
  }
}
