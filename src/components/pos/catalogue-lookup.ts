import type { Line } from "./types";

/**
 * A business with more items than the POS page carries (`catalog.more`): what has to be looked up on the server for
 * what the cashier sees now — the typed search (2+ letters), else the category tab. Null = nothing to look up.
 */
export function lookupKey(q: string, cat: number | null | "featured"): string | null {
  const t = q.trim().toLowerCase();
  return t.length >= 2 ? `q:${t}` : typeof cat === "number" ? `c:${cat}` : null;
}

/** What an empty grid says: still looking, one letter is not searched on the server, or nothing matches. */
export function emptyGrid({ more, looking, q }: { more: boolean; looking: boolean; q: string }): "looking" | "hint" | "none" {
  if (looking) return "looking";
  return more && q.trim().length === 1 ? "hint" : "none";
}

/**
 * The cart brought back after a reload held items this page did not carry, and the server has answered for them
 * (`asked` = their ids, `prices` = today's price of each one still sold here).
 * - no longer sold: the line goes — but not from a kept bill or an open order (`keepAll`)
 * - the cart was opened for another price group (`reprice`): the line takes that price, unless the cashier has
 *   changed its rate since (`saved` = the lines as they came back)
 */
export function settleRestored(lines: Line[], { asked, prices, saved, keepAll, reprice }: {
  asked: ReadonlySet<number>; prices: ReadonlyMap<number, number>; saved: readonly Line[]; keepAll: boolean; reprice: boolean;
}): Line[] {
  const was = new Map(saved.map((l) => [l.key, l.unitPrice]));
  return lines
    .filter((l) => keepAll || !asked.has(l.variationId) || prices.has(l.variationId))
    .map((l) => {
      const p = reprice && asked.has(l.variationId) && was.get(l.key) === l.unitPrice ? prices.get(l.variationId) : undefined;
      return p == null || p === l.unitPrice ? l : { ...l, unitPrice: p };
    });
}
