import { itemValues, pad, type TemplateCtx } from "./template";
import type { ScaleItem } from "./items";
import { COLUMN_LABELS, type ColumnKey, type ScaleFileFormat } from "./types";

/** docs/35 §Export — the file a scale's software imports: delimited (CSV / ; / tab / |) or fixed width. */
const VALUE_OF: Record<ColumnKey, string> = { plu: "plu", itemCode: "itemcode", name: "name", price: "price", cents: "cents", unit: "unit", shelfDays: "shelf", tareG: "tare", sku: "sku", category: "category" };
const NUMERIC_COL = new Set<ColumnKey>(["plu", "itemCode", "price", "cents", "shelfDays", "tareG"]);

function cell(v: string, f: ScaleFileFormat): string {
  if (f.delimiter === "fixed") return v.replace(/[\r\n]+/g, " ");
  const clean = v.replace(/[\r\n]+/g, " ");
  if (!f.quote) return clean.split(f.delimiter).join(" ");
  return /["\s,;|\t]/.test(clean) || clean.includes(f.delimiter) ? `"${clean.replace(/"/g, '""')}"` : clean;
}

export function buildFile(items: readonly ScaleItem[], f: ScaleFileFormat, ctx: TemplateCtx = {}): string {
  const eol = f.lineEnding === "crlf" ? "\r\n" : "\n";
  const join = (cells: string[]) => (f.delimiter === "fixed" ? cells.join("") : cells.join(f.delimiter));
  const rows: string[] = [];
  if (f.header) rows.push(join(f.columns.map((c) => cell(pad(c.header || COLUMN_LABELS[c.key], f.delimiter === "fixed" ? c.width : 0, false), f))));
  const tctx = { ...ctx, weighedCode: f.weighedCode, countedCode: f.countedCode };
  items.forEach((i, n) => {
    const v = itemValues(i, n, tctx);
    rows.push(join(f.columns.map((c) => cell(pad(v[VALUE_OF[c.key]] ?? "", f.delimiter === "fixed" ? c.width : 0, NUMERIC_COL.has(c.key)), f))));
  });
  return rows.join(eol) + (rows.length ? eol : "");
}

export const fileNameOf = (f: ScaleFileFormat) => `${f.fileName}.${f.extension}`;
