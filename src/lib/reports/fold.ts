import type { Column } from "./types";

/**
 * Screen layout for report grids, in the same style as the lists (components/documents/ListCells.tsx): a detail
 * column rides as a second line under the column it describes — the date / reference / who under the bill number,
 * the mobile / GSTIN under the party, the SKU / variation / HSN under the product — and status words become badges.
 * Only text-like columns fold (never amounts), so totals don't change. CSV and print keep every column as it is.
 */
const RULES: Array<{ hosts: string[]; under: string[] }> = [
  { hosts: ["doc_no", "particulars"], under: ["doc_date", "paid_at", "reference_no", "by_user", "sold_by"] },
  { hosts: ["customer", "supplier", "contact", "name"], under: ["mobile", "gstin", "contact_type"] },
  { hosts: ["product", "item"], under: ["variation", "sku", "hsn"] },
];
const FOLDABLE = new Set<Column["kind"]>([undefined, "text", "mono", "date", "datetime"]);

export type FoldedColumn = Column & { sub: Column[] };

/** Columns to draw on screen, each with the columns folded under it. A folded column never shows on its own. */
export function foldColumns(columns: Column[]): FoldedColumn[] {
  const keys = new Set(columns.map((c) => c.key));
  const hostOf = new Map<string, string>();
  for (const rule of RULES) {
    const host = rule.hosts.find((h) => keys.has(h));
    if (!host) continue;
    for (const u of rule.under) {
      const c = columns.find((x) => x.key === u);
      if (c && !hostOf.has(u) && FOLDABLE.has(c.kind) && !c.num) hostOf.set(u, host);
    }
  }
  return columns.filter((c) => !hostOf.has(c.key)).map((c) => ({ ...c, sub: columns.filter((x) => hostOf.get(x.key) === c.key) }));
}

/** Status words as badges: which tone a value gets. */
const STATUS_KEYS = new Set(["status", "payment_status", "delivery_status"]);
const TONES: Record<string, "green" | "amber" | "red" | "blue" | "neutral"> = {
  paid: "green", final: "green", received: "green", completed: "green", delivered: "green", active: "green", settled: "green", ready: "green",
  partial: "amber", partially_received: "amber", pending: "amber", ordered: "blue", in_transit: "blue", confirmed: "blue", draft: "neutral",
  due: "red", cancelled: "red", overdue: "red", expired: "red", inactive: "red",
};
export function statusTone(c: Column, v: unknown): "green" | "amber" | "red" | "blue" | "neutral" | null {
  if (!STATUS_KEYS.has(c.key) || v == null || v === "") return null;
  return TONES[String(v).toLowerCase().replace(/ /g, "_")] ?? "neutral";
}
