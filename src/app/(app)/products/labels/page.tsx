import { requirePermission, can } from "@/lib/auth/session";
import { labelPriceGroups, labelPrinters, labelRowsForDocument, labelRowsForSerials, labelVariations, labelVariationsOfProducts, listLabelTemplates, type LabelRow } from "@/lib/services/labels";
import { decodeLabelItems } from "@/lib/labels";
import { LabelsWorkbench } from "@/components/products/LabelsWorkbench";
import { LinkButton, PageHeader } from "@/components/ui";
import type { SPRec } from "@/lib/list-params";

const DOC_WORD: Record<string, string> = { purchase: "purchase", opening_stock: "opening stock", stock_adjustment: "stock adjustment", production: "production" };

/**
 * Products › Print labels (modules/products.md §Labels). Rows come from the product list's ticks (`?p=`), a product
 * page (`?items=vid:qty`), a purchase / opening stock / adjustment (`?doc=` — the received quantities and that
 * document's batches), serial numbers (`?serials=`), or the search here. Pick a template, change it for this print if
 * needed, and Print — the print tab draws exactly what the preview shows.
 */
export default async function ProductLabelsPage({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requirePermission("product.print_labels");
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const ids = (k: string) => str(k).split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const asked = decodeLabelItems(str("items"));
  const docId = Number(str("doc"));
  const [fromProducts, fromItems, doc, serials, templates, priceGroups, printers] = await Promise.all([
    labelVariationsOfProducts(session, ids("p")),
    labelVariations(session, asked.map((a) => a.variationId)),
    Number.isInteger(docId) && docId > 0 ? labelRowsForDocument(session, docId) : null,
    labelRowsForSerials(session, ids("serials")),
    listLabelTemplates(session),
    labelPriceGroups(session),
    labelPrinters(session),
  ]);
  const qty = new Map(asked.map((a) => [a.variationId, a.qty]));
  const seen = new Set<string>();
  const initial: LabelRow[] = [...(doc?.rows ?? []), ...serials, ...fromItems.map((v) => ({ ...v, qty: qty.get(v.variationId!) ?? 1 })), ...fromProducts]
    .filter((v) => (seen.has(v.key) ? false : (seen.add(v.key), true)));
  const b = session.business!;
  const back = doc?.type === "purchase" ? `/purchases/${docId}` : "/products";
  return (
    <div>
      <PageHeader title="Print labels" subtitle="Barcode labels for shelves and packs — pick the items, how many of each, and the label size."
        actions={<LinkButton href={back} variant="secondary" hotkey="Esc" data-hotkey="cancel">Back</LinkButton>} />
      <LabelsWorkbench initial={initial} from={doc ? `${DOC_WORD[doc.type] ?? "stock"} ${doc.docNo ?? ""}`.trim() : null} templates={templates} startTemplateId={Number(str("t")) || null}
        priceGroups={priceGroups} printers={printers.map((p) => ({ id: p.id, name: p.name, networked: p.connection === "network" && !!p.ip, profile: p.cfg.profile }))}
        canEditLayout={can(session, "settings.labels")} canGenerate={can(session, "product.update")} shop={b.name} sym={b.currencySymbol}
        today={new Intl.DateTimeFormat("en-CA", { timeZone: b.timeZone ?? "Asia/Kolkata" }).format(new Date())} />
    </div>
  );
}
