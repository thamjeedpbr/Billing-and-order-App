import { barcodeSvg } from "@/lib/barcode";
import type { LayoutPlaced } from "@/lib/repair-layout";
import { isPlacedLabel, layoutLabel, pageOf, type LabelContext, type LabelItem, type LabelTemplate, type PlacedLabel } from "@/lib/labels";

/** A label of a sheet: a product label (laid out from the template) or one already placed (used-phone tag, repair sticker). */
export type SheetItem = LabelItem | PlacedLabel;

/** Placed elements in mm, inside a `relative` box: what every label and repair layout is drawn from. */
export function PlacedEls({ els }: { els: LayoutPlaced[] }) {
  return <>{els.map((e, i) => e.kind === "text" ? (
        <div key={i} style={{ position: "absolute", left: `${e.xMm}mm`, top: `${e.yMm}mm`, width: `${e.wMm}mm`, height: `${e.hMm * 1.15}mm`, fontSize: `${e.hMm}mm`, lineHeight: 1.15, fontWeight: e.bold ? 700 : 400,
          fontFamily: e.mono ? '"Quikpair Currency", ui-monospace, Menlo, Consolas, monospace' : undefined, letterSpacing: e.mono ? "0.04em" : undefined, textAlign: e.align ?? "center", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{e.text}</div>
      ) : e.kind === "rule" ? (
        <div key={i} style={{ position: "absolute", left: `${e.xMm}mm`, top: `${e.yMm}mm`, width: `${e.wMm}mm`, height: `${e.hMm}mm`, background: "#000", printColorAdjust: "exact", WebkitPrintColorAdjust: "exact" }} />
      ) : e.kind === "image" ? (
        // the customer's signature from our own storage
        <img key={i} src={e.url} alt="Customer signature" style={{ position: "absolute", left: `${e.xMm}mm`, top: `${e.yMm}mm`, width: `${e.wMm}mm`, height: `${e.hMm}mm`, objectFit: "contain" }} />
      ) : (
        <div key={i} style={{ position: "absolute", left: `${e.xMm}mm`, top: `${e.yMm}mm`, width: `${e.wMm}mm`, height: `${e.hMm}mm`, lineHeight: 0 }}
          dangerouslySetInnerHTML={{ __html: barcodeSvg(e, { width: e.wMm, height: e.hMm }) }} />
      ))}</>;
}

/**
 * Barcode labels on paper (modules/products.md §Labels). Server- and client-safe: the print page and the preview on
 * /products/labels draw the same markup from the same layout (lib/labels.ts `layoutLabel`), so print = preview.
 * Everything is placed in mm. The barcode SVG is generated from the code only (no user HTML).
 */
export function Label({ item, t, ctx }: { item: SheetItem; t: LabelTemplate; ctx: LabelContext }) {
  const els = isPlacedLabel(item) ? item.els : layoutLabel(item, t, ctx).els;
  return (
    <div className="label relative overflow-hidden bg-white text-black" style={{ width: `${t.labelWMm}mm`, height: `${t.labelHMm}mm`, fontFamily: '"Quikpair Currency", Arial, Helvetica, sans-serif' }}>
      <PlacedEls els={els} />
    </div>
  );
}

/** How many labels a list of rows makes. */
export const labelTotal = (items: Array<{ qty: number }>) => items.reduce((a, i) => a + Math.max(0, Math.floor(i.qty)), 0);

/**
 * The pages: each item repeated `qty` times, filled left to right, top to bottom. A sheet page is the paper with its
 * margins and gaps; a roll page is one row of labels. `onlyPage` draws just that page (the preview shows the first).
 */
export function LabelPages({ items, t, ctx, onlyPage }: { items: Array<SheetItem & { qty: number }>; t: LabelTemplate; ctx: LabelContext; onlyPage?: number }) {
  const page = pageOf(t);
  const total = labelTotal(items);
  const pages = Math.ceil(total / page.perPage);
  const from = onlyPage == null ? 0 : onlyPage * page.perPage, to = onlyPage == null ? total : Math.min(total, from + page.perPage);
  // the labels of the wanted range, without building the whole run
  const slots: Array<{ n: number; item: SheetItem }> = [];
  let n = 0;
  for (const it of items) {
    const q = Math.max(0, Math.floor(it.qty));
    for (let k = Math.max(0, from - n); k < q && n + k < to; k++) slots.push({ n: n + k, item: it });
    n += q;
    if (n >= to) break;
  }
  const first = onlyPage ?? 0, last = onlyPage == null ? pages - 1 : onlyPage;
  const out = [];
  for (let p = first; p <= last; p++) {
    const mine = slots.filter((s) => Math.floor(s.n / page.perPage) === p);
    out.push(
      <div key={p} className="label-page relative bg-white" style={{ width: `${page.wMm}mm`, height: `${page.hMm}mm` }}>
        {mine.map((s) => {
          const i = s.n % page.perPage, col = i % t.across, row = Math.floor(i / t.across);
          return (
            <div key={s.n} className="label-slot absolute" style={{ left: `${t.leftMm + col * (t.labelWMm + t.colGapMm)}mm`, top: `${(t.media === "sheet" ? t.topMm : 0) + row * (t.labelHMm + t.rowGapMm)}mm` }}>
              <Label item={s.item} t={t} ctx={ctx} />
            </div>
          );
        })}
      </div>,
    );
  }
  return <>{out}</>;
}

/** The print page's sheet: the paper size for the printer, one page after another; on screen, pages with a faint edge. */
export function LabelSheet({ items, t, ctx }: { items: Array<SheetItem & { qty: number }>; t: LabelTemplate; ctx: LabelContext }) {
  const page = pageOf(t);
  return (<>
    <style>{`@page { size: ${page.wMm}mm ${page.hMm}mm; margin: 0; }
@media print { html, body { background: #fff !important; margin: 0 !important; padding: 0 !important; } div:has(> .labels-root) { padding: 0 !important; min-height: 0 !important; background: #fff !important; } .no-print { display: none !important; } .label-page { break-after: page; page-break-after: always; box-shadow: none !important; margin: 0 !important; } .label-page:last-child { break-after: auto; page-break-after: auto; } .label-slot { outline: 0 !important; } }
@media screen { .label-page { margin: 0 auto 12px; box-shadow: 0 1px 4px rgba(16,24,40,.25); } .label-slot { outline: 1px dashed #cbd5e1; } }`}</style>
    <div className="labels-root"><LabelPages items={items} t={t} ctx={ctx} /></div>
  </>);
}
