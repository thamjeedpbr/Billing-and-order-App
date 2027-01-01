import { ForbiddenError, UnauthenticatedError, requirePermission } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { zatcaPdf } from "@/lib/services/zatca-pdf";

/** GET /api/zatca/<document id>/pdf — the e-invoice PDF (PDF/A-3) with the ZATCA XML inside. Saudi only; needs the print right. */
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const no = (error: string, status: number) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
  const id = Number((await params).id);
  try {
    const session = await requirePermission("sale.print");
    const f = Number.isInteger(id) && id > 0 ? await zatcaPdf(session, id, req) : null;
    if (!f) return no("This bill was not found.", 404);
    return new Response(new Uint8Array(f.bytes), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${f.name}"`, "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof UnauthenticatedError) return no("Please sign in.", 401);
    if (e instanceof ForbiddenError) return no("You don't have the right to print bills.", 403);
    if (e instanceof AppError) return no(e.message, 409);
    console.error("[zatca pdf]", e);
    return no("Something went wrong", 500);
  }
}
