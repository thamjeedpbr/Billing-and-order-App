import "server-only";
import { and, eq } from "drizzle-orm";
import type { Session } from "@/lib/auth/session";
import { getDb, schema as s } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { buildPrintDoc } from "@/lib/print/build/document";
import { printPagePdf } from "@/lib/print/html-pdf";
import { zatcaPrintable } from "./zatca";

/** documents.type → its print page (print/build/document.ts); a debit note is a sale. */
const SLUG: Record<string, string> = { sale: "sale", sale_return: "sale_return", advance: "advance" };

type Signed = { kind: string; qr: string; xml: string; clearedXml: string | null; status: string };
/**
 * The XML that goes inside the PDF — ZATCA's cleared copy of a B2B invoice, the signed one of a B2C invoice — or why
 * there is no valid e-invoice yet. Same rule as the QR on the print (zatcaPrintable).
 */
export function einvoiceXml(z: Signed | null | undefined): { xml: string } | { wait: string } {
  if (!z) return { wait: "This bill is not signed for ZATCA, so there is no e-invoice XML to put in the PDF." };
  if (z.status === "rejected") return { wait: "ZATCA rejected this bill, so it is not a valid tax invoice. Fix it and sign it again first." };
  if (zatcaPrintable(z)?.pending) return { wait: "ZATCA has not cleared this bill yet. Download the e-invoice PDF once it is cleared." };
  return { xml: z.clearedXml ?? z.xml };
}

/**
 * The e-invoice PDF of a bill, credit / debit note or advance invoice: the A4 print (the company's own template) as
 * PDF/A-3 with the ZATCA XML inside. null = not found or not this user's (the print's own rule: view right and branch).
 */
export async function zatcaPdf(session: Session, documentId: number, req: Request): Promise<{ bytes: Uint8Array; name: string } | null> {
  const bid = session.business!.id, db = await getDb();
  const [d] = await db.select({ type: s.documents.type }).from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, bid))).limit(1);
  const slug = d && SLUG[d.type];
  const doc = slug ? await buildPrintDoc(session, slug, documentId) : null;
  if (!doc) return null;
  const [z] = await db.select({ kind: s.zatcaDocuments.kind, qr: s.zatcaDocuments.qr, xml: s.zatcaDocuments.xml, clearedXml: s.zatcaDocuments.clearedXml, status: s.zatcaDocuments.status, docNo: s.documents.docNo })
    .from(s.zatcaDocuments).innerJoin(s.documents, eq(s.documents.id, s.zatcaDocuments.documentId))
    .where(and(eq(s.zatcaDocuments.documentId, documentId), eq(s.zatcaDocuments.businessId, bid))).limit(1);
  const x = einvoiceXml(z);
  if ("wait" in x) throw new AppError(x.wait);
  const { einvoiceFileName, pdfA3WithXml } = await import("@/lib/zatca/pdf-a3"); // pdf-lib loads only when a PDF is made
  const no = z!.docNo ?? String(documentId);
  const name = einvoiceFileName(x.xml) ?? no.replace(/[^\w.-]+/g, "_");
  const printed = await printPagePdf(`/print/doc/${slug}/${documentId}?paper=a4&copies=1`, req);
  return { bytes: await pdfA3WithXml(printed, { xml: x.xml, xmlName: `${name}.xml`, title: no, author: session.business!.name }), name: `${name}.pdf` };
}
