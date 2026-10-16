import { requireSuperAdmin } from "@/lib/auth/session";
import { exportBusinessStream } from "@/lib/services/tenant-move";

/** Super admin › business › Export data: the business's complete data as a .backup.gz download (docs/20 §6). */
export const dynamic = "force-dynamic";
export async function GET(_req: Request, { params }: { params: Promise<{ businessId: string }> }) {
  try { await requireSuperAdmin(); } catch { return new Response("not found", { status: 404 }); }
  const bid = Number((await params).businessId);
  if (!Number.isInteger(bid) || bid <= 0) return new Response("bad id", { status: 400 });
  try {
    const stream = await exportBusinessStream(bid);
    const name = `business-${bid}-${new Date().toISOString().slice(0, 10)}.backup.gz`;
    return new Response(stream, { headers: { "Content-Type": "application/gzip", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" } });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Export failed", { status: 409 });
  }
}
