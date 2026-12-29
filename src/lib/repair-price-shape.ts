import Decimal from "decimal.js";
import { cleanPrice } from "@/lib/price-update-shape";

/**
 * Repair prices (modules/repair.md §Repair prices), shared by the screen and the server. Pure: no I/O.
 *
 * A price is named by its charge and price group: `"<charge id>:<group id>"`, group 0 = Normal.
 * Excel, sheet "Models": Ref · Item · Brand · Model · one per charge and group ("Labour – Normal", "Labour – B2B");
 * sheet "Issues": Issue · Used for · On every job · one per group (the default charges).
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

export type PriceSource = "own" | "model_normal" | "default" | "default_normal";
/**
 * What a charge costs for one price group, and where that comes from: the model's own price for the group, else the
 * model's Normal price, else the default charge of the group, else the default Normal charge. `skip`: leave this one
 * place out (what an empty box falls back to). The screen, the server, Excel and the AI connector all use this.
 */
export function resolvePrice(at: { model?: (k: PriceKey) => string | null | undefined; fallback: (k: PriceKey) => string | null | undefined }, chargeTypeId: number, groupId: number | null, skip?: PriceSource): { value: string; from: PriceSource } | null {
  const own = priceKey(chargeTypeId, groupId), normal = priceKey(chargeTypeId, 0);
  const steps: Array<[PriceSource, string | null | undefined]> = [
    ["own", at.model?.(own)], ...(groupId ? [["model_normal", at.model?.(normal)] as [PriceSource, string | null | undefined]] : []),
    ["default", at.fallback(own)], ...(groupId ? [["default_normal", at.fallback(normal)] as [PriceSource, string | null | undefined]] : []),
  ];
  for (const [from, value] of steps) if (from !== skip && value != null && value !== "") return { value, from };
  return null;
}
/** Is this charge used for this kind of item? No list = every item. */
export const usedForItem = (c: { usedFor: string[] | null }, item: string) => !c.usedFor || c.usedFor.includes(item);

/** A name as stored: no double or outer spaces. */
export const tidyName = (v: string) => v.replace(/\s+/g, " ").trim();

export const FILE_HEAD = { ref: "Ref", category: "Item", brand: "Brand", model: "Model" } as const;
type Named = { id: number; name: string };
export type FileColumn = "ref" | "category" | "brand" | "model" | PriceKey | "";
const norm = (v: string) => v.toLowerCase().replace(/[‐-―−]/g, "-").replace(/\s*-\s*/g, " - ").replace(/\s+/g, " ").trim();
const priceHead = (t: Named, g: Named) => `${t.name} – ${groupLabel(g)}`;

/** Every price column, in the order of the file. `groups` starts with Normal (id 0). */
export const priceColumns = (types: Named[], groups: Named[]) => types.flatMap((t) => groups.map((g) => ({ key: priceKey(t.id, g.id), label: priceHead(t, g) })));

/** Which column is what. A column named after a charge alone ("Labour") is its Normal price. Each target once. */
export function mapFileHeader(header: string[], types: Named[], groups: Named[]): FileColumn[] {
  const names = new Map<string, FileColumn>([["ref", "ref"], ["item", "category"], ["category", "category"], ["brand", "brand"], ["model", "model"]]);
  for (const c of priceColumns(types, groups)) if (!names.has(norm(c.label))) names.set(norm(c.label), c.key);
  for (const t of types) if (!names.has(norm(t.name))) names.set(norm(t.name), priceKey(t.id, 0));
  const used = new Set<string>();
  return header.map((h) => { const c = names.get(norm(h)) ?? ""; if (!c || used.has(c)) return ""; used.add(c); return c; });
}

/** Typed in a price cell of the file: take the price away, so the default charge is used again. */
export const isDefaultWord = (v: string) => /^default$/i.test(v.trim());
export const ISSUE_HEAD = { name: "Issue", usedFor: "Used for", everyJob: "On every job" } as const;
export type IssueColumn = "name" | "usedFor" | "everyJob" | `g${number}` | "";
export const issueColumns = (groups: Named[]) => [ISSUE_HEAD.name, ISSUE_HEAD.usedFor, ISSUE_HEAD.everyJob, ...groups.map(groupLabel)];
export function mapIssueHeader(header: string[], groups: Named[]): IssueColumn[] {
  const names = new Map<string, IssueColumn>([["issue", "name"], ["used for", "usedFor"], ["on every job", "everyJob"]]);
  for (const g of groups) if (!names.has(norm(groupLabel(g)))) names.set(norm(groupLabel(g)), `g${g.id}`);
  const used = new Set<string>();
  return header.map((h) => { const c = names.get(norm(h)) ?? ""; if (!c || used.has(c)) return ""; used.add(c); return c; });
}
/** Which sheet of an uploaded workbook is what: by its columns, so a renamed or moved sheet still works. */
export function sortSheets(sheets: string[][][]): { table: string[][]; issues: string[][] } {
  const has = (t: string[][], h: string) => (t[0] ?? []).some((c) => norm(c) === h);
  const filled = sheets.filter((t) => t.length > 1);
  const issues = filled.find((t) => has(t, "issue") && !has(t, "model")) ?? [];
  return { issues, table: filled.find((t) => t !== issues && (has(t, "model") || has(t, "ref"))) ?? filled.find((t) => t !== issues) ?? [] };
}
