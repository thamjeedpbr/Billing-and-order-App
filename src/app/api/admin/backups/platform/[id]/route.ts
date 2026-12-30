import { requireSuperAdmin } from "@/lib/auth/session";
import { platformBackupFile } from "@/lib/services/platform-backup";

/** Super admin › Storage › Platform backup › Download: the stored file as it is, still encrypted (docs/31 §A5). */
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try { await requireSuperAdmin(); } catch { return new Response("not found", { status: 404 }); }
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return new Response("bad id", { status: 400 });
  try {
    const f = await platformBackupFile(id);
    if (!f) return new Response("That copy isn't there any more", { status: 404 });
    return new Response(f.body as BodyInit, { headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${f.name}"`, "Cache-Control": "no-store" } });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Couldn't read the backup", { status: 409 });
  }
}
