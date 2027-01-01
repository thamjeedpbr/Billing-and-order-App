import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import type { Tx } from "./stock";
import { enqueueJob, renderBill } from "./print";
import { picturePayload, type Band } from "@/lib/print/picture";
import { MARGIN_SCHEME_NOTE, usedInvoiceInfo } from "./used-devices";
import { serialNote } from "@/lib/serials";
import { taxWords } from "@/lib/tax-system";
import { zatcaTlv } from "@/lib/zatca";
import { xmlTotals } from "@/lib/zatca/sign";
import { zatcaPrintable } from "./zatca";

/**
 * A sale's receipt for a network thermal printer (ESC/POS, modules/kitchen-orders.md §3 print queue): the same words
 * as the browser receipt (print/doc/sale/[id]) — used phones carry "Used · IMEI · Grade · Margin scheme" under the line,
 * the GST breakup leaves the margin-scheme lines out (their tax is on the margin and not shown to the buyer), and the
 * margin-scheme declaration (MARGIN_SCHEME_NOTE, rule 32(5)) prints above the footer. Plain text; escpos.ts turns it
 * into printer bytes when the job is printed. A Saudi VAT business's receipt is titled "Simplified Tax Invoice" and
 * carries the ZATCA QR (lib/zatca.ts), printed as a native QR code on ESC/POS printers.
 */
export async function saleReceiptText(tx: Tx, businessId: number, saleId: number): Promise<string | null> {
  const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, saleId), eq(s.documents.businessId, businessId), eq(s.documents.type, "sale")));
  if (!d) return null;
  const [b] = await tx.select({ name: s.businesses.name, timeZone: s.businesses.timeZone, settings: s.businesses.settings, countryId: s.businesses.countryId, taxLabel1: s.businesses.taxLabel1, taxNumber1: s.businesses.taxNumber1 }).from(s.businesses).where(eq(s.businesses.id, businessId));
  const [loc] = d.locationId ? await tx.select({ name: s.locations.name, city: s.locations.city, mobile: s.locations.mobile }).from(s.locations).where(eq(s.locations.id, d.locationId)) : [];
  const [cust] = d.contactId ? await tx.select({ name: s.contacts.displayName, isDefault: s.contacts.isDefault }).from(s.contacts).where(eq(s.contacts.id, d.contactId)) : [];
  const lines = await tx.execute<{ id: number; name: string; quantity: string; unit_price_inc: string; line_total: string; note: string | null; serial_numbers: string[] | null }>(sql`
    select dl.id::int, coalesce(nullif(dl.description, ''), p.name || case when v.name is not null and v.name <> 'DEFAULT' then ' - ' || v.name else '' end) as name,
           dl.quantity::text, dl.unit_price_inc::text, dl.line_total::text, dl.note, dl.serial_numbers
      from document_lines dl join products p on p.id = dl.product_id left join variations v on v.id = dl.variation_id
     where dl.document_id = ${d.id} order by dl.line_no`);
  const pays = await tx.execute<{ method: string | null; amount: string }>(sql`
    select pm.name as method, pa.amount::text from payment_allocations pa join payments p on p.id = pa.payment_id left join payment_methods pm on pm.id = p.payment_method_id
     where pa.document_id = ${d.id} and p.deleted_at is null order by p.paid_at, p.id`);
  const used = await usedInvoiceInfo(tx, businessId, d.id);
  const breakup = (used?.hasMargin ? used.otherTax : (d.taxBreakup as Array<{ component: string; rate: number; amount: string }> | null) ?? [])
    .filter((c) => new Decimal(c.amount).abs().gt(0.004));
  const tw = taxWords(b);
  const [zrow] = tw.zatca ? await tx.select({ kind: s.zatcaDocuments.kind, qr: s.zatcaDocuments.qr, xml: s.zatcaDocuments.xml, clearedXml: s.zatcaDocuments.clearedXml, status: s.zatcaDocuments.status }).from(s.zatcaDocuments).where(eq(s.zatcaDocuments.documentId, d.id)) : [];
  const z = zatcaPrintable(zrow);
  // a signed bill: its own VAT (as in its QR, zatca/fit.ts); a B2B one prints ZATCA's QR once cleared, the Phase 1 QR before
  const st = zrow ? xmlTotals(zrow.clearedXml ?? zrow.xml) : null;
  const phase1 = () => (tw.zatca && b?.taxNumber1 ? zatcaTlv({ seller: b.name, vatNumber: b.taxNumber1, time: d.docDate, total: d.grandTotal, vat: d.taxAmount }) : null);
  const zatca = z ? (z.qr ?? (z.phase1 ? phase1() : null)) : phase1();
  const footer = ((b?.settings as Record<string, unknown> | null)?.receipt as Record<string, unknown> | undefined)?.footer;
  return renderBill({
    businessName: b?.name ?? "", locationName: loc ? [loc.name, loc.city].filter(Boolean).join(", ") : "", address: loc?.mobile ?? "",
    docNo: d.docNo, tokenNo: d.tokenNo, docDate: d.docDate, timeZone: b?.timeZone ?? undefined,
    customerName: cust && !cust.isDefault ? cust.name : null, customerLabel: "Customer",
    lines: lines.map((l) => {
      const u = used?.lines[Number(l.id)];
      const usedNote = u ? ["Used device", u.imei ? `IMEI ${u.imei}` : null, u.grade ? `Grade ${u.grade}` : null, u.margin ? "Margin scheme" : null].filter(Boolean).join(" · ") : null;
      return { name: l.name, qty: l.quantity, price: l.unit_price_inc, total: l.line_total, note: [l.note, usedNote, u?.imei ? null : serialNote(l.serial_numbers)].filter(Boolean).join("\n") || null };
    }),
    subtotal: d.subtotal, discount: d.discountAmount, tax: st ? st.vat : d.taxAmount, grandTotal: d.grandTotal,
    // no breakup recorded (older bills): leave taxLines out so renderBill prints the plain "Tax" line instead of none
    ...(breakup.length || used?.hasMargin ? { taxLines: breakup.map((c) => ({ label: `${c.component} ${Number(c.rate)}% (incl.)`, amount: st && breakup.length === 1 && !used?.hasMargin ? st.vat : new Decimal(c.amount).toFixed(2) })) } : {}),
    declaration: used?.hasMargin ? MARGIN_SCHEME_NOTE : null,
    payments: pays.map((p) => ({ method: p.method ?? "Paid", amount: p.amount })),
    change: "0", balanceDue: Decimal.max(new Decimal(d.grandTotal).minus(d.paidTotal), 0).toFixed(2),
    footerText: typeof footer === "string" ? footer : "",
    taxNo: b?.taxNumber1 ? `${b.taxLabel1 || tw.number}: ${b.taxNumber1}` : null,
    title: tw.zatca ? (z?.pending ?? (zrow?.kind === "standard" ? "Tax Invoice" : "Simplified Tax Invoice")) : null, qr: zatca,
  });
}

/**
 * docs/33 P5 text mode: the sale's PrintDoc through the thermal template the shop prints with (heading, labels, footer,
 * QR, 80 / 58 mm by the printer's characters per line). Null when it isn't a final sale the user may see.
 */
export async function saleReceiptFromDoc(session: Session, saleId: number, locationId: number | null, chars: number | null | undefined): Promise<string | null> {
  const [{ buildSalePrintDoc }, { resolvePrint }, { renderPrintDocText }, { getDb }] = await Promise.all([
    import("@/lib/print/build/sale"), import("./print-templates"), import("@/lib/print/text"), import("@/lib/db/client"),
  ]);
  const doc = await buildSalePrintDoc(session, saleId);
  if (!doc) return null;
  const r = await resolvePrint(await getDb(), session.business!, { locationId, kind: doc.kind, paper: "thermal", frozen: doc.source?.frozen });
  return renderPrintDocText(doc, r.settings, chars || (r.settings.style.width === 58 ? 32 : 48));
}

/** Queue a final sale's receipt on a network printer of its shop (print job kind "bill"): as text, or the `picture` the counter drew (lib/print/picture.ts). */
export async function queueSaleReceiptTx(tx: Tx, session: Session, input: { id: number; printerId: number; picture?: Band[] }) {
  const bid = session.business!.id;
  const [d] = await tx.select({ id: s.documents.id, status: s.documents.status, locationId: s.documents.locationId, createdBy: s.documents.createdBy, type: s.documents.type }).from(s.documents)
    .where(and(eq(s.documents.id, input.id), eq(s.documents.businessId, bid), inArray(s.documents.type, ["sale", "sales_order"])));
  // an order not billed yet: its order bill and kitchen slip, as the counter drew them (docs/43)
  const order = d?.type === "sales_order";
  const otherShop = d?.locationId != null && !can(session, "location.access_all") && !session.locationIds.includes(d.locationId);
  if (!d || otherShop || (!order && !can(session, "sale.view_all") && d.createdBy !== session.user.id)) throw new AppError("Invoice not found");
  if (order ? d.status === "cancelled" || !input.picture : d.status !== "final") throw new AppError(order ? "This order can't be printed here" : "Only a billed invoice can be printed");
  const [p] = await tx.select({ id: s.printers.id, locationId: s.printers.locationId, isActive: s.printers.isActive, connection: s.printers.connection, profile: s.printers.profile, chars: s.printers.charsPerLine }).from(s.printers)
    .where(and(eq(s.printers.id, input.printerId), eq(s.printers.businessId, bid)));
  if (!p || !p.isActive) throw new AppError("Printer not found", "printerId");
  if (p.connection === "browser") throw new AppError("That printer prints from the browser — use Print receipt", "printerId");
  // label printers (TSPL / ZPL, or USB on one computer) can't take a receipt: the job would sit unprinted
  if (p.profile === "tspl" || p.profile === "zpl" || p.connection === "usb_local") throw new AppError("That is a label printer — pick a receipt printer", "printerId");
  if (input.picture) {
    if (p.profile !== "escpos") throw new AppError("That printer can't print pictures — pick another", "printerId");
    if (p.locationId != null && d.locationId != null && p.locationId !== d.locationId) throw new AppError("That printer belongs to another shop", "printerId");
    const jobId = await enqueueJob(tx, { businessId: bid, locationId: (p.locationId ?? d.locationId)!, printerId: p.id, kind: "bill", payload: picturePayload(input.picture), previewText: "Receipt (picture)", refTable: "documents", refId: d.id });
    return { jobId };
  }
  // the company's thermal template (Settings › Print templates) on the PrintDoc, as the browser receipt; the plain
  // text receipt only when the document can't be built
  const text = (await saleReceiptFromDoc(session, d.id, d.locationId, p.chars)) ?? await saleReceiptText(tx, bid, d.id);
  if (!text) throw new AppError("Invoice not found");
  const jobId = await enqueueJob(tx, { businessId: bid, locationId: (p.locationId ?? d.locationId)!, printerId: p.id, kind: "bill", payload: text, previewText: text, refTable: "documents", refId: d.id });
  return { jobId };
}
