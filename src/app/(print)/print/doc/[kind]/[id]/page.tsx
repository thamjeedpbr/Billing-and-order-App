import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { PREF_COOKIES } from "@/components/pos/device-prefs";
import { ReceiptOnPrinter } from "@/components/print/auto-print";
import { chosenPrinter } from "@/lib/print/counter";
import { counterPrinters } from "@/lib/services/counter-print";
import { requirePermission, requireSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { getSalesOrder } from "@/lib/services/sales-orders";
import { resolvePrint } from "@/lib/services/print-templates";
import { buildPrintDoc, isPrintSlug, needsSalePrint } from "@/lib/print/build/document";
import type { Paper } from "@/lib/print/doc";
import { templateDef } from "@/components/print/templates";
import { businessDarkness } from "@/lib/print/settings";
import { T80Token } from "@/components/print/templates/t80-token";

/** India: what each copy of a tax invoice says (Rule 48 CGST Rules). */
const IN_COPIES = ["Original for recipient", "Duplicate for transporter", "Triplicate for supplier"];

/**
 * One print route for every document (docs/33 §5) — `<kind>` is a slug of build/document.ts (sale, delivery,
 * sale_return, quotation, sales_order, purchase, purchase_return): a builder makes the PrintDoc, services/print-templates.ts picks the
 * template (branch → business → country pack; the version frozen on the bill), the template lays it out.
 *  - `?paper=a4|thermal` forces a paper (`?format=a4|receipt`, the old route's, still works);
 *  - `?template=a4.saudi` / `?tid=12` previews a built-in / a company template (Settings › Print templates);
 *  - `?copies=1` prints one copy whatever the company's choice (the e-invoice PDF, services/zatca-pdf.ts);
 *  - `?auto=1` (the counter printing after a bill): the desktop app closes the window once the receipt printed.
 */
export default async function PrintDocPage({ params, searchParams }: { params: Promise<{ kind: string; id: string }>; searchParams: Promise<{ paper?: string; format?: string; auto?: string; template?: string; tid?: string; copies?: string }> }) {
  const { kind, id } = await params;
  const sp = await searchParams;
  if (!isPrintSlug(kind) || !/^\d+$/.test(id)) notFound();
  // sales prints need sale.print; the rest their own view right, which the builder checks on the document
  const session = needsSalePrint(kind) ? await requirePermission("sale.print") : await requireSession();
  const b = session.business!;
  const autoClose = sp.auto === "1";
  const forced: Paper | null = sp.paper === "a4" || sp.format === "a4" ? "a4" : sp.paper === "thermal" || sp.format === "receipt" ? "thermal" : null;

  const doc = await buildPrintDoc(session, kind, Number(id));
  if (!doc) {
    if (kind !== "sale") notFound();
    // not billed yet: an open counter / kitchen order prints its token slip
    const order = await getSalesOrder(session, Number(id));
    if (!order) notFound();
    return <T80Token order={order} businessName={b.name} timeZone={b.timeZone} darkness={businessDarkness(b.settings)} autoClose={autoClose} />;
  }
  const paper: Paper = forced ?? (doc.kind === "pos_bill" ? "thermal" : "a4");
  const r = await resolvePrint(await getDb(), b, {
    locationId: doc.source?.locationId ?? null, kind: doc.kind, paper, frozen: doc.source?.frozen,
    preview: { key: sp.template ?? null, templateId: sp.tid && /^\d+$/.test(sp.tid) ? Number(sp.tid) : null },
  });
  const { Component } = templateDef(r.key);
  const copies = paper === "a4" && sp.copies !== "1" ? r.copies : 1;
  const label = (i: number) => (copies < 2 ? null : doc.tax.india ? IN_COPIES[i] ?? `Copy ${i + 1}` : i === 0 ? "Original" : `Copy ${i + 1}`);
  // a billed sale's receipt goes to this device's "Printer for this counter" (kitchen-orders.md §3a); a template preview doesn't
  const jar = kind === "sale" && paper === "thermal" && doc.status === "final" && !sp.template && !sp.tid ? (await cookies()).get(PREF_COOKIES.printer)?.value : undefined;
  const printer = jar ? chosenPrinter(jar, b.id, await counterPrinters(await getDb() as never, session, null)).printer : null;
  return (
    <ReceiptOnPrinter to={printer && { saleId: Number(id), printer }}>
      {Array.from({ length: copies }, (_, i) => (
        <Component key={i} doc={doc} s={r.settings} copy={label(i)} more={i < copies - 1} autoClose={paper === "thermal" && autoClose} />
      ))}
    </ReceiptOnPrinter>
  );
}
