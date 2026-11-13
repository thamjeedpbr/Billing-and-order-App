import { requirePermission } from "@/lib/auth/session";
import { labelRowsForDocument, labelRowsForSerials, labelVariations, listLabelTemplates, pickTemplate } from "@/lib/services/labels";
import { decodeLabelItems } from "@/lib/labels";
import { LabelSheet } from "@/components/products/LabelSheet";
import { LabelRunPrint } from "@/components/products/LabelRunPrint";
import { AutoPrint } from "../print/reports/[slug]/print";
import type { SPRec } from "@/lib/list-params";

/**
 * Barcode labels print view (modules/products.md §Labels).
 * - `?run=<id>` — from the label screen: exactly what it previewed (rows + the template as changed for that print).
 * - `?items=vid:qty,…`, `?doc=<purchase id>` or `?serials=id,id` — a plain link: the saved template `?t=<id>` (else the
 *   shop's default).
 */
export default async function LabelsPrint({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requirePermission("product.print_labels");
  const sp = await searchParams;
  const b = session.business!;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  if (/^[a-z0-9]{6,40}$/.test(str("run"))) return <LabelRunPrint id={str("run")} shop={b.name} sym={b.currencySymbol} />;
  const asked = decodeLabelItems(str("items"));
  const qty = new Map(asked.map((a) => [a.variationId, a.qty]));
  const ids = (k: string) => str(k).split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const [found, doc, serials, templates] = await Promise.all([
    labelVariations(session, asked.map((a) => a.variationId)),
    Number(str("doc")) > 0 ? labelRowsForDocument(session, Number(str("doc"))) : null,
    labelRowsForSerials(session, ids("serials")),
    listLabelTemplates(session),
  ]);
  const items = [...found.map((v) => ({ ...v, qty: qty.get(v.variationId!) ?? 1 })), ...(doc?.rows ?? []), ...serials];
  if (!items.length) return <div className="mx-auto max-w-md rounded bg-white p-6 text-center text-[13px]">No labels to print. Pick products on Products › Print labels.</div>;
  return (<>
    <LabelSheet items={items} t={pickTemplate(templates, Number(str("t")) || null)} ctx={{ shop: b.name, sym: b.currencySymbol }} />
    <AutoPrint />
  </>);
}
