/**
 * Product details from a maker's own barcode (EAN-13 / EAN-8 / UPC-A), from free public product lists
 * (modules/products.md §Barcode lookup). Pure apart from the `fetch` it is handed, so the parsing is testable.
 *
 * Sources, in order:
 *   1. Open Food Facts + Open Beauty Facts + Open Products Facts (one database family, free, no key, no quota) —
 *      food and drink, cosmetics, general goods. Asked together; the first that knows the code wins.
 *   2. UPCitemdb trial (free, no key, about 100 lookups a day per server) — electronics and general retail.
 * In-store codes (prefix 2, what the shop's own Generate and weighing scales make) are never looked up.
 */
import { gtinCheckDigit } from "./ean";

export type GtinKind = "EAN13" | "EAN8" | "UPCA";
export type BarcodeInfo = {
  code: string;
  kind: GtinKind;
  name: string;
  brand: string | null;
  /** pack size as printed, e.g. "330 ml" */
  quantity: string | null;
  /** category names from the source, most general first (matched against the shop's own categories) */
  categories: string[];
  description: string | null;
  imageUrl: string | null;
  source: string;
};

/** What a scanned code is: a maker's retail barcode we can look up, an in-store code, or something else (Code 128 text). */
export function classifyCode(raw: string): { kind: GtinKind; code: string } | { kind: "instore" | "other"; code: string } {
  const code = raw.trim();
  if (!/^\d+$/.test(code)) return { kind: "other", code };
  const valid = gtinCheckDigit(code.slice(0, -1)) === Number(code.slice(-1));
  if (code.length === 13 && valid) return { kind: code.startsWith("2") ? "instore" : "EAN13", code };
  if (code.length === 12 && valid) return { kind: /^[245]/.test(code) ? "instore" : "UPCA", code };
  if (code.length === 8 && valid) return { kind: code.startsWith("2") ? "instore" : "EAN8", code };
  // GTIN-14 on cartons: the 13 digits after the packaging digit are the item's own EAN when it starts with 0
  if (code.length === 14 && valid && code.startsWith("0")) return classifyCode(code.slice(1));
  return { kind: "other", code };
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
const UA = "BillingApp/1.0 (product barcode lookup)";
const clean = (v: unknown, max = 200) => (typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : null);
const https = (v: unknown) => (typeof v === "string" && /^https:\/\/\S+$/.test(v) && v.length < 1000 ? v : null);
/** "Pepsi" + "330 ml" → "Pepsi 330 ml", unless the name already says the size. */
export function nameWithSize(name: string, qty: string | null) {
  if (!qty) return name;
  const squash = (s: string) => s.toLowerCase().replace(/\s+/g, "");
  return squash(name).includes(squash(qty)) ? name : `${name} ${qty}`;
}

const OFF_HOSTS = [
  ["world.openfoodfacts.org", "Open Food Facts"],
  ["world.openbeautyfacts.org", "Open Beauty Facts"],
  ["world.openproductsfacts.org", "Open Products Facts"],
] as const;
const OFF_FIELDS = "product_name,product_name_en,generic_name,generic_name_en,brands,quantity,categories,image_front_url,image_url";

/** One Open … Facts answer → details, or null when the code is unknown there. */
export function parseOpenFacts(code: string, kind: GtinKind, source: string, j: unknown): BarcodeInfo | null {
  const o = j as { status?: number; product?: Record<string, unknown> } | null;
  const p = o?.status === 1 ? o.product : null;
  if (!p) return null;
  const name = clean(p.product_name_en) ?? clean(p.product_name) ?? clean(p.generic_name_en) ?? clean(p.generic_name);
  if (!name) return null;
  const quantity = clean(p.quantity, 40);
  // "Beverages, Carbonated drinks, en:sodas" → ["Beverages", "Carbonated drinks", "sodas"]
  const categories = (clean(p.categories, 600) ?? "").split(",").map((c) => c.trim().replace(/^[a-z]{2}:/, "").replace(/-/g, " ").trim()).filter(Boolean).slice(0, 12);
  const brand = clean((clean(p.brands) ?? "").split(",")[0], 80);
  const desc = clean(p.generic_name_en) ?? clean(p.generic_name);
  return { code, kind, name: nameWithSize(name, quantity), brand, quantity, categories, description: desc && desc !== name ? desc : null, imageUrl: https(p.image_front_url) ?? https(p.image_url), source };
}

/** UPCitemdb trial answer → details, or null when it has no item. */
export function parseUpcItemDb(code: string, kind: GtinKind, j: unknown): BarcodeInfo | null {
  const it = (j as { items?: Array<Record<string, unknown>> } | null)?.items?.[0];
  const name = it && clean(it.title);
  if (!it || !name) return null;
  const categories = (clean(it.category, 300) ?? "").split(">").map((c) => c.trim()).filter(Boolean);
  const images = Array.isArray(it.images) ? it.images : [];
  return {
    code, kind, name, brand: clean(it.brand, 80), quantity: clean(it.size, 40), categories,
    description: clean(it.description, 500), imageUrl: images.map(https).find(Boolean) ?? null, source: "UPCitemdb",
  };
}

export class LookupUnavailable extends Error {}

/**
 * Ask the sources for one retail code. Null = none of them knows it. Throws `LookupUnavailable` when every source that
 * was asked failed (offline, timed out, over the daily limit) — so "not found" is only said when it is true.
 */
export async function lookupGtin(code: string, kind: GtinKind, fetchFn: Fetch, timeoutMs = 4000): Promise<BarcodeInfo | null> {
  // Open … Facts keys products by EAN-13: a UPC-A is the same code with a leading 0
  const ean = kind === "UPCA" ? `0${code}` : code;
  const get = async (url: string) => {
    const r = await fetchFn(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
    if (r.status === 404) return null; // Open … Facts answers an unknown code with 404 + status 0
    if (!r.ok) throw new LookupUnavailable(`${r.status}`);
    return r.json();
  };
  let failed = 0;
  const open = await Promise.all(OFF_HOSTS.map(async ([host, source]) => {
    try { return parseOpenFacts(code, kind, source, await get(`https://${host}/api/v2/product/${ean}.json?fields=${OFF_FIELDS}`)); }
    catch { failed++; return null; }
  }));
  const hit = open.find(Boolean);
  if (hit) return hit;
  try { return parseUpcItemDb(code, kind, await get(`https://api.upcitemdb.com/prod/trial/lookup?upc=${code}`)); }
  catch { failed++; }
  if (failed === OFF_HOSTS.length + 1) throw new LookupUnavailable("every source failed");
  return null;
}

/**
 * The shop category that best fits the source's categories: a sub-category whose name matches beats a top category;
 * among those, the more specific (later) source category wins. Names compare case- and plural-insensitively.
 */
export function matchCategory<C extends { id: number; name: string; parentId: number | null }>(cats: C[], wanted: string[]): { categoryId: number | null; subCategoryId: number | null } {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/(ies)$/, "y").replace(/s$/, "");
  const want = wanted.map(norm);
  let best: { c: C; score: number } | null = null;
  for (const c of cats) {
    const at = want.lastIndexOf(norm(c.name));
    if (at < 0) continue;
    const score = at * 2 + (c.parentId ? 1 : 0);
    if (!best || score > best.score) best = { c, score };
  }
  if (!best) return { categoryId: null, subCategoryId: null };
  return best.c.parentId ? { categoryId: best.c.parentId, subCategoryId: best.c.id } : { categoryId: best.c.id, subCategoryId: null };
}

/** The shop's "pieces" unit (pcs / piece / nos / each), or its only unit — what a product made from a scan is sold in. */
export function pieceUnit<U extends { name: string; shortName: string }>(units: U[]): U | undefined {
  return units.find((x) => /^(pcs?|pieces?|nos?|ea|each)$/i.test(x.shortName) || /^(pcs?|pieces?|nos?)$/i.test(x.name)) ?? (units.length === 1 ? units[0] : undefined);
}
