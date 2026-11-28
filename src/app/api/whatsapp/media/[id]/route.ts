import { requirePermission } from "@/lib/auth/session";
import { mediaOfMessage } from "@/lib/services/whatsapp-inbox";

/** docs/31 §B4 — a photo, voice message or document from a WhatsApp chat, read from the business's own store. */
export const dynamic = "force-dynamic";
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return new Response("bad id", { status: 400 });
  let file;
  try {
    const session = await requirePermission("whatsapp.inbox.view");
    if (!session.business) throw new Error();
    file = await mediaOfMessage(session, id);
  } catch { return new Response("not found", { status: 404 }); }
  if (!file) return new Response("not found", { status: 404 });
  const name = (file.name ?? `whatsapp-${id}`).replace(/[^\w.\- ]+/g, "_");
  return new Response(file.body, { headers: { "content-type": file.contentType, "content-disposition": `inline; filename="${name}"`, "cache-control": "private, max-age=3600" } });
}
