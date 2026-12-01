import { describe, expect, it } from "vitest";
import { amountInWords, amountInWordsAr, numberInWords, numberInWordsAr } from "@/lib/words";

describe("amountInWords (English)", () => {
  it("keeps India's wording for rupees", () => {
    expect(amountInWords(125430.5)).toBe("Rupees One Lakh Twenty Five Thousand Four Hundred Thirty and Fifty Paise Only");
    expect(amountInWords(125430.5, "INR")).toBe("Rupees One Lakh Twenty Five Thousand Four Hundred Thirty and Fifty Paise Only");
    expect(amountInWords(1, "INR")).toBe("Rupees One Only");
  });
  it("uses the business currency and international grouping elsewhere", () => {
    expect(amountInWords(4011.5, "SAR")).toBe("Four Thousand Eleven Saudi Riyals and Fifty Halalas Only");
    expect(amountInWords(1, "SAR")).toBe("One Saudi Riyal Only");
    expect(amountInWords(0.01, "SAR")).toBe("Zero Saudi Riyals and One Halala Only");
    expect(amountInWords(1250000, "AED")).toBe("One Million Two Hundred Fifty Thousand UAE Dirhams Only");
    expect(amountInWords(12.05, "usd")).toBe("Twelve US Dollars and Five Cents Only");
  });
  it("prints the code for a currency it has no words for", () => {
    expect(amountInWords(100, "XYZ")).toBe("One Hundred XYZ Only");
  });
  it("rounds to the hundredth and ignores the sign", () => {
    expect(amountInWords(-10.999, "SAR")).toBe("Eleven Saudi Riyals Only");
    expect(amountInWords("", "SAR")).toBe("Zero Saudi Riyals Only");
  });
  it("numberInWords: both systems", () => {
    expect(numberInWords(10000000)).toBe("One Crore");
    expect(numberInWords(10000000, "international")).toBe("Ten Million");
    expect(numberInWords(2000000001, "international")).toBe("Two Billion One");
    expect(numberInWords(0, "international")).toBe("Zero");
  });
});

describe("amountInWordsAr (tafqit)", () => {
  it("numbers", () => {
    expect(numberInWordsAr(0)).toBe("صفر");
    expect(numberInWordsAr(1)).toBe("واحد");
    expect(numberInWordsAr(11)).toBe("أحد عشر");
    expect(numberInWordsAr(21)).toBe("واحد وعشرون");
    expect(numberInWordsAr(100)).toBe("مائة");
    expect(numberInWordsAr(1000)).toBe("ألف");
    expect(numberInWordsAr(2000)).toBe("ألفان");
    expect(numberInWordsAr(4000)).toBe("أربعة آلاف");
    expect(numberInWordsAr(15000)).toBe("خمسة عشر ألفًا");
    expect(numberInWordsAr(100000)).toBe("مائة ألف");
    expect(numberInWordsAr(1000000)).toBe("مليون");
    expect(numberInWordsAr(3250)).toBe("ثلاثة آلاف ومائتان وخمسون");
  });
  it("riyals and halalas", () => {
    expect(amountInWordsAr(4011.5, "SAR")).toBe("فقط أربعة آلاف وأحد عشر ريالاً سعودياً وخمسون هللة لا غير");
    expect(amountInWordsAr(1, "SAR")).toBe("فقط ريال سعودي لا غير");
    expect(amountInWordsAr(2, "SAR")).toBe("فقط ريالان سعوديان لا غير");
    expect(amountInWordsAr(5, "SAR")).toBe("فقط خمسة ريالات سعودية لا غير");
    expect(amountInWordsAr(100, "SAR")).toBe("فقط مائة ريال سعودي لا غير");
    expect(amountInWordsAr(0.25, "SAR")).toBe("فقط صفر ريال سعودي وخمسة وعشرون هللة لا غير");
  });
  it("dirhams", () => {
    expect(amountInWordsAr(30, "AED")).toBe("فقط ثلاثون درهماً إماراتياً لا غير");
  });
});
