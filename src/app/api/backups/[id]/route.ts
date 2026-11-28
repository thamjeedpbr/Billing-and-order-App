import { and, eq } from "drizzle-orm";
import { requirePermission } from "@/lib/auth/session";
import { getControlDb, getDb, schema as s } from "@/lib/db/client";
import { logEvent } from "@/lib/db/log";
import { backupResponse } from "@/lib/services/backups";

/** Settings › Backups › Download, for an encrypted copy or one in a backup store of its own: opened here (docs/31 §A2). */
export const dynamic = "force-dynamic";
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  let bid: number, userId: number;
  try { const session = await requirePermission("settings.backup"); if (!session.business) throw new Error(); bid = session.business.id; userId = session.user.id; } catch { return new Response("not found", { status: 404 }); }
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return new Response("bad id", { status: 400 });
  const [run] = await (await getControlDb()).select().from(s.backupRuns).where(and(eq(s.backupRuns.id, id), eq(s.backupRuns.businessId, bid)));
  if (!run) return new Response("not found", { status: 404 });
  await logEvent(await getDb(), { businessId: bid, userId, entity: "backup_runs", entityId: id, action: "downloaded", changes: {} });
  return backupResponse(run);
}
