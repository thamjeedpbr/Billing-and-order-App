/** The seven emirates in VAT 201 order (box 1a–1g), with the PINT AE code (IBR-128-AE) and the spellings a State field may carry. Pure — client-safe. */
export const EMIRATES: Array<{ box: string; name: string; code: string; alias: RegExp }> = [
  { box: "1a", name: "Abu Dhabi", code: "AUH", alias: /^(abu\s*dhabi|auh|ad|abudhabi|al\s*ain)$/i },
  { box: "1b", name: "Dubai", code: "DXB", alias: /^(dubai|dxb|du)$/i },
  { box: "1c", name: "Sharjah", code: "SHJ", alias: /^(sharjah|shj|sh)$/i },
  { box: "1d", name: "Ajman", code: "AJM", alias: /^(ajman|ajm|aj)$/i },
  { box: "1e", name: "Umm Al Quwain", code: "UAQ", alias: /^(umm\s*al[\s-]*quwain|uaq|uq)$/i },
  { box: "1f", name: "Ras Al Khaimah", code: "RAK", alias: /^(ras\s*al[\s-]*khaimah|rak)$/i },
  { box: "1g", name: "Fujairah", code: "FUJ", alias: /^((al[\s-]*)?fujairah|fuj|fu)$/i },
];
/** The emirate of a location's State text ("Dubai", "DXB", "Emirate of Sharjah"…), or null. */
export function emirateOf(state: string | null | undefined): (typeof EMIRATES)[number] | null {
  const s = (state ?? "").trim().replace(/^emirate\s+of\s+/i, "").replace(/\s+emirate$/i, "").trim();
  return s ? EMIRATES.find((e) => e.alias.test(s)) ?? null : null;
}
