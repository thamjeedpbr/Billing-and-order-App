/**
 * Phones have no POS: a sale there is made on New bill (docs/24 §4.7). Every link to the POS keeps its `/pos…` address;
 * on a phone it opens the same thing on the bill screen instead. Someone who may not make bills (`sale.create`)
 * but works the counter keeps the POS, or they would have nowhere to sell.
 */
type Q = { get(name: string): string | null };

/** Where a POS address leads on a phone: the same customer, kept bill or device, on the bill screen. */
export function phoneSaleHref(q: Q): string {
  const id = (k: string) => { const n = Number(q.get(k)); return Number.isInteger(n) && n > 0 ? n : null; };
  const draft = id("draftId") ?? id("edit");
  if (draft) return `/sales/${draft}/edit`;
  const out = new URLSearchParams();
  const customer = id("customer"), imei = q.get("imei")?.trim();
  if (customer) out.set("contactId", String(customer));
  if (imei) out.set("imei", imei);
  const s = out.toString();
  return s ? `/sales/new?${s}` : "/sales/new";
}

/** A phone by what its browser says of itself (Android tablets and iPads don't say "Mobile"). */
export const isPhoneUa = (ua: string | null | undefined) => /\bMobile\b/.test(ua ?? "") && !/\biPad\b/.test(ua ?? "");

/** Browser only: a phone-size screen, or a phone turned on its side. */
export const onPhone = () => window.matchMedia("(max-width: 639px), (pointer: coarse) and (max-height: 500px)").matches;
