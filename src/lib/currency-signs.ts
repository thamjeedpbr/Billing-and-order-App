/**
 * The new Gulf currency signs (docs/06 §19). Unicode added them only recently, so many phones, PCs and printers still
 * draw an empty box:
 *   ⃁ U+20C1 SAUDI RIYAL SIGN  (Unicode 17, Sept 2025)
 *   ⃃ U+20C3 UAE DIRHAM SIGN   (Unicode 18, Sept 2026)
 * Inside the app and on printed pages our own font draws them (app/fonts/currency-signs.woff2, "Quikpair Currency",
 * built by scripts/build-currency-font.py; the riyal is SAMA's official outline). Text that leaves the app (WhatsApp, SMS, a copied message) can't carry
 * that font, so there the sign is spelled as its code: plainSigns().
 */
export const RIYAL_SIGN = "⃁";
export const DIRHAM_SIGN = "⃃";

/** The font that draws the two signs: put it first in a font-family list (it has no other glyphs). */
export const CURRENCY_FONT = '"Quikpair Currency"';

const CODE: Record<string, string> = { [RIYAL_SIGN]: "SAR", [DIRHAM_SIGN]: "AED" };
const SIGN = /[⃁⃃]/;

/** Does this text hold a sign most devices can't draw yet? */
export const hasNewSign = (s: string | null | undefined) => !!s && SIGN.test(s);

/**
 * For text read outside the app: "⃁1,234.50" → "SAR 1,234.50", "1,234.50 ⃃" → "1,234.50 AED". Other text is left
 * as it is.
 */
export function plainSigns(s: string): string {
  if (!hasNewSign(s)) return s;
  return s
    .replace(/[  ]?([⃁⃃])[  ]?/g, (_m, c: string, at: number, all: string) => {
      const before = at > 0 && !/[\s([{]/.test(all[at - 1]!) ? " " : "";
      const end = at + _m.length;
      const after = end < all.length && !/[\s)\]}.,;:!?]/.test(all[end]!) ? " " : "";
      return `${before}${CODE[c]}${after}`;
    });
}
