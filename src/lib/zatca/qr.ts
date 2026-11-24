/**
 * Saudi Arabia — ZATCA e-invoicing (Fatoorah) Phase 1 QR code (docs/modules/tax-and-invoice-templates.md §Tax
 * systems). Every tax invoice and simplified (POS) invoice carries a QR whose text is base64 of five TLV fields:
 * 1 seller name · 2 VAT registration number · 3 time stamp (ISO 8601) · 4 invoice total with VAT · 5 VAT total.
 * Each field is one tag byte, one length byte (UTF-8 bytes) and the value.
 *
 * Phase 2 (integration: UBL XML, cryptographic stamp, reporting / clearance through ZATCA's API) is NOT done here —
 * a taxpayer whose Phase 2 wave has started needs it on top of this.
 */
export type ZatcaFields = { seller: string; vatNumber: string; time: Date | string; total: string | number; vat: string | number };

const money = (v: string | number) => Number(v).toFixed(2);

/** ISO 8601 in UTC without milliseconds, as ZATCA's samples write it: 2022-04-25T15:30:00Z. */
export const zatcaTime = (d: Date | string) => new Date(d).toISOString().replace(/\.\d{3}Z$/, "Z");

export function zatcaTlv(f: ZatcaFields): string {
  const enc = new TextEncoder();
  const parts = [f.seller.trim(), f.vatNumber.trim(), zatcaTime(f.time), money(f.total), money(f.vat)].map((v, i) => {
    const bytes = enc.encode(v);
    if (bytes.length > 255) throw new Error(`ZATCA QR field ${i + 1} is longer than 255 bytes`);
    return [i + 1, bytes.length, ...bytes];
  });
  const all = Uint8Array.from(parts.flat());
  let bin = ""; for (const b of all) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** A VAT number ZATCA accepts: 15 digits, starting and ending with 3. */
export const validSaudiVat = (v: string | null | undefined) => /^3\d{13}3$/.test((v ?? "").trim());
