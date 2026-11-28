import { eq } from "drizzle-orm";
import { requireSuperAdmin } from "@/lib/auth/session";
import { getControlDb, schema as s } from "@/lib/db/client";
import { backupResponse } from "@/lib/services/backups";

/** Super admin › business › Storage & backup › Download, for an encrypted copy: opened here with its passphrase (docs/31 §A2). */
export const dynamic = "force-dynamic";
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try { await requireSuperAdmin(); } catch { return new Response("not found", { status: 404 }); }
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return new Response("bad id", { status: 400 });
  const [run] = await (await getControlDb()).select().from(s.backupRuns).where(eq(s.backupRuns.id, id));
  if (!run) return new Response("not found", { status: 404 });
  return backupResponse(run);
}

