/**
 * The New rental screen's prefill from the URL (modules/rental.md §Booking desk) — pure, so the availability desk, the
 * calendar and the tests share one format:
 *   /rentals/new?start=2026-11-14T09:00&end=2026-11-15T09:00&loc=3&items=12,15x2,18:55
 * `start` / `end` are on the shop's clock (what a datetime-local input holds) or a plain date (start 09:00, end 20:00);
 * `items` is a comma list of productId, productId x qty (bulk) or productId : serialId (a unit pinned).
 */
export type PrefillItem = { productId: number; qty: number; serialId: number | null };
export type RentalPrefill = { start: string | null; end: string | null; locationId: number | null; items: PrefillItem[] };

const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

function local(v: string, dayTime: string): string | null {
  if (LOCAL.test(v)) return v;
  if (DAY.test(v)) return `${v}T${dayTime}`;
  return null;
}

export function parsePrefill(sp: Record<string, string | string[] | undefined>): RentalPrefill {
  let start = local(one(sp.start), "09:00"), end = local(one(sp.end), "20:00");
  // an end that is not after the start is dropped (the editor then keeps its own default length)
  if (start && end && end <= start) end = null;
  if (!start) { start = null; end = null; }
  const loc = Number(one(sp.loc));
  const items: PrefillItem[] = [];
  const seenUnits = new Set<number>();
  for (const raw of one(sp.items).split(",").slice(0, 30)) {
    const m = /^(\d{1,12})(?:x(\d{1,6}(?:\.\d{1,4})?)|:(\d{1,12}))?$/.exec(raw.trim());
    if (!m) continue;
    const productId = Number(m[1]), serialId = m[3] ? Number(m[3]) : null, qty = serialId ? 1 : m[2] ? Number(m[2]) : 1;
    if (!(productId > 0) || !(qty > 0)) continue;
    if (serialId) { if (seenUnits.has(serialId)) continue; seenUnits.add(serialId); }
    // the same bulk item twice adds up
    const same = !serialId ? items.find((i) => i.productId === productId && !i.serialId) : undefined;
    if (same) same.qty += qty; else items.push({ productId, qty, serialId });
  }
  return { start, end, locationId: Number.isInteger(loc) && loc > 0 ? loc : null, items };
}

/** The link the availability desk / calendar opens: the reverse of parsePrefill. */
export function prefillHref(p: { start?: string | null; end?: string | null; locationId?: number | null; items?: PrefillItem[] }): string {
  const q = new URLSearchParams();
  if (p.start) q.set("start", p.start);
  if (p.end) q.set("end", p.end);
  if (p.locationId) q.set("loc", String(p.locationId));
  if (p.items?.length) q.set("items", p.items.map((i) => (i.serialId ? `${i.productId}:${i.serialId}` : i.qty !== 1 ? `${i.productId}x${i.qty}` : String(i.productId))).join(","));
  const s = q.toString();
  return `/rentals/new${s ? `?${s}` : ""}`;
}
