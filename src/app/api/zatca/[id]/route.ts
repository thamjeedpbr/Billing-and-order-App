import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { requirePermission } from "@/lib/auth/session";
import { getSale } from "@/lib/services/sales";

/** The signed ZATCA XML of a bill or credit note (the cleared one ZATCA stamped, for a B2B invoice). Saudi only. */
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("sale.view_own");
  const docId = Number(id);
  if (!Number.isInteger(docId)) return new Response("not found", { status: 404 });
  const db = await getDb();
  const [d] = await db.select({ type: s.documents.type, parentId: s.documents.parentId }).from(s.documents).where(and(eq(s.documents.id, docId), eq(s.documents.businessId, session.business!.id))).limit(1);
  // a credit note is seen by whoever may see its bill
  const saleId = d?.type === "sale" ? docId : d?.type === "sale_return" ? d.parentId : null;
  if (!saleId || !(await getSale(session, saleId))) return new Response("not found", { status: 404 });
  const [z] = await db.select({ xml: s.zatcaDocuments.xml, cleared: s.zatcaDocuments.clearedXml, uuid: s.zatcaDocuments.uuid, docNo: s.documents.docNo })
    .from(s.zatcaDocuments).innerJoin(s.documents, eq(s.documents.id, s.zatcaDocuments.documentId))
    .where(and(eq(s.zatcaDocuments.documentId, docId), eq(s.zatcaDocuments.businessId, session.business!.id))).limit(1);
  if (!z) return new Response("not found", { status: 404 });
  // the cleared XML (stored decoded) unless ?v=own asks for the one this app signed and sent
  const cleared = new URL(req.url).searchParams.get("v") === "own" ? null : z.cleared;
  const xml = cleared ?? z.xml;
  const name = `${(z.docNo ?? z.uuid).replace(/[^\w.-]+/g, "_")}${cleared ? "-cleared" : ""}.xml`;
  return new Response(xml, { headers: { "Content-Type": "application/xml; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" } });
}
