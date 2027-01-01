import { notFound } from "next/navigation";
import { can, ForbiddenError } from "@/lib/auth/session";
import { pageSession } from "@/lib/auth/page-session";
import { productionOrder } from "@/lib/services/production-order";
import { printShell } from "@/lib/print/shell";
import { PrintShell } from "@/components/print/templates/shell";
import { heading } from "@/components/print/blocks/common";
import type { PrintDoc } from "@/lib/print/doc";
import { ProductionOrderSheet } from "@/components/manufacturing/ProductionOrderSheet";

/** Production order (modules/manufacturing.md §Production order print): one production, planned and/or actual. Auto-prints. */
export default async function ProductionOrderPrint({ params }: { params: Promise<{ id: string }> }) {
  const session = await pageSession();
  if (!can(session, "manufacturing.production.view_all")) throw new ForbiddenError("manufacturing.production.view_all");
  const o = await productionOrder(session, Number((await params).id));
  if (!o) notFound();
  const shell = await printShell(session, { kind: "goods_received", paper: "a4" });
  const ar = !!heading(shell.head as PrintDoc, shell.s).ar;
  return (
    <PrintShell head={shell.head} s={shell.s} paper="a4" footer={false} title={{ en: "Production order", ar: ar ? "أمر تصنيع" : null }}>
      <ProductionOrderSheet o={o} sym={shell.head.locale.symbol} ar={ar} tz={session.business!.timeZone} />
    </PrintShell>
  );
}
