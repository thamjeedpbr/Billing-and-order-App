import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getSalesOrder } from "@/lib/services/sales-orders";
import { buildSalePrintDoc } from "@/lib/print/build/sale";
import type { Paper } from "@/lib/print/doc";
import { TEMPLATES, templateFor } from "@/components/print/templates";
import { T80Token } from "@/components/print/templates/t80-token";

/**
 * One print route for every document (docs/33 §5): a builder makes the PrintDoc, the template assigned to the
 * document kind lays it out. P0 serves `sale` — POS bills on 80 mm, table-view invoices on A4.
 *  - `?paper=a4|thermal` forces a paper (`?format=a4|receipt`, the old route's, still works);
 *  - `?auto=1` (the counter printing after a bill): the desktop app closes the window once the receipt printed.
 */
export default async function PrintDocPage({ params, searchParams }: { params: Promise<{ kind: string; id: string }>; searchParams: Promise<{ paper?: string; format?: string; auto?: string }> }) {
  const { kind, id } = await params;
  const sp = await searchParams;
  if (kind !== "sale" || !/^\d+$/.test(id)) notFound();
  const session = await requirePermission("sale.print");
  const autoClose = sp.auto === "1";
  const forced: Paper | null = sp.paper === "a4" || sp.format === "a4" ? "a4" : sp.paper === "thermal" || sp.format === "receipt" ? "thermal" : null;

  const doc = await buildSalePrintDoc(session, Number(id));
  if (!doc) {
    // not billed yet: an open counter / kitchen order prints its token slip
    const order = await getSalesOrder(session, Number(id));
    if (!order) notFound();
    const b = session.business!;
    return <T80Token order={order} businessName={b.name} timeZone={b.timeZone} autoClose={autoClose} />;
  }
  const paper: Paper = forced ?? (doc.kind === "pos_bill" ? "thermal" : "a4");
  const { Component } = TEMPLATES[templateFor(paper)];
  return <Component doc={doc} autoClose={paper === "thermal" && autoClose} />;
}
