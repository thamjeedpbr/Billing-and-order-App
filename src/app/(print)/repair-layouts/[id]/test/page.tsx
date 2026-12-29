import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getRepairLayout, sampleLabels } from "@/lib/services/repair-layouts";
import { labelPrinterOption, labelPrinters } from "@/lib/services/labels";
import { LabelSheet } from "@/components/products/LabelSheet";
import { UseLabelTools } from "@/components/print/UseLabelTools";
import { ReceiptAutoPrint } from "@/components/print/auto-print";
import { LayoutPages } from "@/components/repairs/layouts/LayoutPages";
import { layoutWarnings, sampleValues } from "@/lib/repair-layout";

export const metadata = { title: "Test print" };

/** Test print of a repair layout (modules/repair.md §Print layouts): one page with made-up details and mm marks, or one sticker. */
export default async function LayoutTest({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("repair.settings");
  const l = await getRepairLayout(session, Number((await params).id));
  if (!l) notFound();
  const b = session.business!;
  if (l.kind === "sticker") {
    const t = sampleLabels(l, b.name);
    const printers = (await labelPrinters(session)).map(labelPrinterOption);
    return (<>
      <LabelSheet items={t.items} t={t.template} ctx={{ shop: b.name, sym: b.currencySymbol }} />
      <UseLabelTools use="layoutTest" id={l.id} qty={1} one t={null} templates={[]} current={null} keep={{}} printers={printers} els={t.items.flatMap((i) => i.els)} warnings={t.warnings} copies={false} autoPrint={!printers.length} />
    </>);
  }
  const values = sampleValues({ shop: b.name }), warnings = layoutWarnings(l.design, values);
  return (<>
    <LayoutPages design={l.design} pages={[{ key: "test", values }]} ruler />
    {warnings.length > 0 && <ul className="no-print mx-auto max-w-xl rounded border border-amber-300 bg-amber-50 px-3 py-1.5 text-[12px] text-amber-900">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
    <p className="no-print mx-auto max-w-xl px-2 text-center text-[12.5px] text-ink-soft">Lay it over your printed form and hold it to the light. The marks are 5 mm apart: whatever it is off by goes in &quot;Move the whole print&quot;.</p>
    <ReceiptAutoPrint kind={l.design.w <= 90 ? "receipt" : "document"} />
  </>);
}
