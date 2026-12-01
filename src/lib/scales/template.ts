import { cents, price2, type ScaleItem } from "./items";
import type { ScaleTcpSettings } from "./types";

/**
 * docs/35 §Network — lines sent to a scale, built from the templates set on the scale (copied from its manual).
 *
 * Placeholders: {plu} {itemcode} {name} {price} {cents} {unit} {weighed} {shelf} {tare} {sku} {category} {index}
 * and, in the header / footer, {count}. `{x:N}` pads to N: numbers with zeros on the left, text with spaces on the
 * right (cut when longer). Escapes: \x02 (any byte in hex), \t, \r, \n, \\.
 */
export const PLACEHOLDERS = ["plu", "itemcode", "name", "price", "cents", "unit", "weighed", "shelf", "tare", "sku", "category", "index", "count"] as const;
const NUMERIC = new Set(["plu", "itemcode", "price", "cents", "weighed", "shelf", "tare", "index", "count"]);
const TOKEN = /\{([a-z]+)(?::(\d{1,3}))?\}/g;

export function unescapeTemplate(t: string): string {
  return t.replace(/\\(x[0-9a-fA-F]{2}|t|r|n|\\)/g, (_, e: string) => e === "t" ? "\t" : e === "r" ? "\r" : e === "n" ? "\n" : e === "\\" ? "\\" : String.fromCharCode(parseInt(e.slice(1), 16)));
}

/** Unknown placeholders in a template, for the editor's error. */
export function templateProblems(t: string): string[] {
  const bad = new Set<string>();
  for (const m of t.matchAll(TOKEN)) if (!(PLACEHOLDERS as readonly string[]).includes(m[1]!)) bad.add(`{${m[1]}}`);
  return [...bad];
}

export function pad(v: string, width: number | undefined, numeric: boolean): string {
  if (!width) return v;
  if (numeric) return v.length >= width ? v.slice(-width) : v.padStart(width, "0");
  return v.length >= width ? v.slice(0, width) : v.padEnd(width, " ");
}

export type TemplateCtx = { weighedCode?: string; countedCode?: string; itemDigits?: number };
export function itemValues(i: ScaleItem, index: number, ctx: TemplateCtx = {}): Record<string, string> {
  return {
    plu: i.plu, itemcode: i.plu.padStart(ctx.itemDigits ?? 5, "0"), name: i.name, price: price2(i.price), cents: cents(i.price),
    unit: i.weighed ? (ctx.weighedCode ?? "kg") : (ctx.countedCode ?? "pcs"), weighed: i.weighed ? "1" : "0",
    shelf: i.shelfDays == null ? "0" : String(i.shelfDays), tare: i.tareG == null ? "0" : String(Math.round(i.tareG)),
    sku: i.sku, category: i.category ?? "", index: String(index + 1),
  };
}

export function fill(t: string, values: Record<string, string>): string {
  return unescapeTemplate(t.replace(TOKEN, (whole, key: string, w?: string) => key in values ? pad(values[key]!, w ? Number(w) : undefined, NUMERIC.has(key)) : whole));
}

const EOL = { crlf: "\r\n", lf: "\n", cr: "\r", none: "" } as const;

/** Bytes of one text line: latin1 = one byte per letter (others become "?"), else UTF-8. */
export function encodeLine(s: string, encoding: ScaleTcpSettings["encoding"]): Uint8Array {
  if (encoding === "utf8") return new TextEncoder().encode(s);
  return Uint8Array.from(Array.from(s), (ch) => { const c = ch.codePointAt(0)!; return c <= 0xff ? c : 0x3f; });
}

/** The frames (one per line) that put these items on the scale — and take `removed` codes off when it has a delete line. */
export function buildFrames(items: readonly ScaleItem[], removed: readonly string[], tcp: ScaleTcpSettings, ctx: TemplateCtx = {}): Uint8Array[] {
  if (!tcp.line.trim()) throw new Error("This scale has no item line set up");
  const eol = EOL[tcp.lineEnding];
  const count = String(items.length);
  const lines: string[] = [];
  if (tcp.header) lines.push(fill(tcp.header, { count }));
  if (tcp.deleteLine.trim()) removed.forEach((plu, n) => lines.push(fill(tcp.deleteLine, { plu, itemcode: plu.padStart(ctx.itemDigits ?? 5, "0"), index: String(n + 1), count })));
  items.forEach((i, n) => lines.push(fill(tcp.line, { ...itemValues(i, n, ctx), count })));
  if (tcp.footer) lines.push(fill(tcp.footer, { count }));
  return lines.map((l) => encodeLine(l + eol, tcp.encoding));
}
