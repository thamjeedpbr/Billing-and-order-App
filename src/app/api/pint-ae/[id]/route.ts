import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { requirePermission } from "@/lib/auth/session";
import { getSale } from "@/lib/services/sales";
import { pintAeOf } from "@/lib/services/pint-ae";
import { taxWords } from "@/lib/tax-system";

/** A UAE B2B bill or credit note as PINT AE XML, to hand to the business's e-invoicing service provider (ASP). */
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("sale.view_own");
  const docId = Number(id);
  if (!Number.isInteger(docId) || !taxWords(session.business!).uae) return new Response("not found", { status: 404 });
  const db = await getDb();
  const [d] = await db.select({ type: s.documents.type, parentId: s.documents.parentId }).from(s.documents).where(and(eq(s.documents.id, docId), eq(s.documents.businessId, session.business!.id))).limit(1);
  const saleId = d?.type === "sale" ? docId : d?.type === "sale_return" ? d.parentId : null;
  if (!saleId || !(await getSale(session, saleId))) return new Response("not found", { status: 404 });
  const out = await pintAeOf(session, docId);
  if (!out) return new Response("Only a final bill to a customer with a UAE TRN is an e-invoice", { status: 404 });
  return new Response(out.xml, { headers: { "Content-Type": "application/xml; charset=utf-8", "Content-Disposition": `attachment; filename="${out.filename}"`, "Cache-Control": "no-store" } });
}
