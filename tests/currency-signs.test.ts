import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { hasNewSign, plainSigns } from "@/lib/currency-signs";
import { toAscii } from "@/lib/print/text";
import { waLink } from "@/lib/phone-core";
import { fmt, fmtPlain } from "@/components/documents/money";

describe("new riyal / dirham signs (docs/06 §19)", () => {
  it("plainSigns spells the signs as their codes, with tidy spacing", () => {
    expect(plainSigns("Total ⃁1,234.50")).toBe("Total SAR 1,234.50");
    expect(plainSigns("Total 1,234.50 ⃃")).toBe("Total 1,234.50 AED");
    expect(plainSigns("(⃁5.00)")).toBe("(SAR 5.00)");
    expect(plainSigns("Due ⃃ 99.00.\nThanks")).toBe("Due AED 99.00.\nThanks");
  });
  it("other symbols are left alone", () => {
    expect(plainSigns("₹1,200 · ﷼ 50 · د.إ 9")).toBe("₹1,200 · ﷼ 50 · د.إ 9");
    expect(hasNewSign("₹1,200")).toBe(false);
    expect(hasNewSign("⃃ 1")).toBe(true);
  });
  it("WhatsApp links carry the code, not the sign", () => {
    const url = waLink("501234567", { dialCode: "966", phoneValidation: null } as never, "Bill ⃁100.00");
    expect(decodeURIComponent(url.split("text=")[1]!)).toBe("Bill SAR 100.00");
  });
  it("dropdowns and tooltips get the code; the page keeps the sign", () => {
    expect(fmt(5, "\u20c3")).toBe("\u20c35.00");
    expect(fmtPlain(5, "\u20c3")).toBe("AED 5.00");
    expect(fmtPlain(5, "\u20c1")).toBe("SAR 5.00");
    expect(fmtPlain(5, "₹")).toBe("₹5.00");
  });
  it("text-mode thermal receipts print the code for both signs", () => {
    expect(toAscii("⃃ 1,200", "AED")).toBe("AED 1,200");
    expect(toAscii("⃁ 1,200", "SAR")).toBe("SAR 1,200");
  });
  it("our font is bundled and holds both glyphs", () => {
    const css = readFileSync("src/app/globals.css", "utf8");
    expect(css).toMatch(/font-family: "Quikpair Currency"; src: url\("\.\/fonts\/currency-signs\.woff2"\)/);
    expect(css).toContain("unicode-range: U+20C1, U+20C3");
    const font = readFileSync("src/app/fonts/currency-signs.woff2");
    expect(String.fromCharCode(...font.subarray(0, 4))).toBe("wOF2");
  });
});
