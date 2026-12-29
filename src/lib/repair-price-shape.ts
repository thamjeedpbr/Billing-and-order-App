import Decimal from "decimal.js";
import { cleanPrice } from "@/lib/price-update-shape";

/**
 * Repair prices (modules/repair.md §Repair prices), shared by the screen and the server. Pure: no I/O.
 *
 * A price is named by its charge and price group: `"<charge id>:<group id>"`, group 0 = Normal.
 * Excel columns: Ref · Category · Brand · Model · one per charge and group ("Labour – Normal", "Labour – B2B").
 */
export type PriceKey = `${number}:${number}`;
export const priceKey = (chargeTypeId: number, groupId: number | null): PriceKey => `${chargeTypeId}:${groupId ?? 0}`;
export const splitKey = (k: string) => { const [t, g] = k.split(":").map(Number); return { typeId: t!, groupId: g || null }; };
export const NORMAL = "Normal";
/** A group the shop itself named "Normal" must not look like the Normal price. */
export const groupLabel = (g: { id: number; name: string }) => (g.id && g.name.trim().toLowerCase() === "normal" ? `${g.name} (price group)` : g.name);

/** "450.0000" → "450" */
export const shownPrice = (v: string | null | undefined) => (v == null || v === "" ? "" : new Decimal(v).toDecimalPlaces(4).toString());
/** The biggest amount numeric(18,4) holds, with room to spare. */
const MAX = new Decimal("999999999999");
/** A price as typed: "" (no price) or a plain amount with at most 4 decimals. */
export function readPrice(v: string | number | null | undefined): { ok: true; value: string } | { ok: false } {
  const p = cleanPrice(v);
  if (!p.ok || p.value === "") return p;
  const d = new Decimal(p.value);
  return d.gt(MAX) ? { ok: false } : { ok: true, value: d.toDecimalPlaces(4).toFixed() };
}
export const samePrice = (a: string, b: string) => { const x = readPrice(a), y = readPrice(b); return x.ok && y.ok && (x.value === "" || y.value === "" ? x.value === y.value : new Decimal(x.value).eq(y.value)); };

/** A name as stored: no double or outer spaces. */
export const tidyName = (v: string) => v.replace(/\s+/g, " ").trim();

export const FILE_HEAD = { ref: "Ref", category: "Category", brand: "Brand", model: "Model" } as const;
type Named = { id: number; name: string };
export type FileColumn = "ref" | "category" | "brand" | "model" | PriceKey | "";
const norm = (v: string) => v.toLowerCase().replace(/[‐-―−]/g, "-").replace(/\s*-\s*/g, " - ").replace(/\s+/g, " ").trim();
const priceHead = (t: Named, g: Named) => `${t.name} – ${groupLabel(g)}`;

/** Every price column, in the order of the file. `groups` starts with Normal (id 0). */
export const priceColumns = (types: Named[], groups: Named[]) => types.flatMap((t) => groups.map((g) => ({ key: priceKey(t.id, g.id), label: priceHead(t, g) })));

/** Which column is what. A column named after a charge alone ("Labour") is its Normal price. Each target once. */
export function mapFileHeader(header: string[], types: Named[], groups: Named[]): FileColumn[] {
  const names = new Map<string, FileColumn>([["ref", "ref"], ["category", "category"], ["brand", "brand"], ["model", "model"]]);
  for (const c of priceColumns(types, groups)) if (!names.has(norm(c.label))) names.set(norm(c.label), c.key);
  for (const t of types) if (!names.has(norm(t.name))) names.set(norm(t.name), priceKey(t.id, 0));
  const used = new Set<string>();
  return header.map((h) => { const c = names.get(norm(h)) ?? ""; if (!c || used.has(c)) return ""; used.add(c); return c; });
}
