import { describe, expect, it } from "vitest";
import { amountInWords, numberInWords } from "@/lib/words";

describe("amountInWords (Indian numbering)", () => {
  it("handles small and round numbers", () => {
    expect(numberInWords(0)).toBe("Zero");
    expect(numberInWords(15)).toBe("Fifteen");
    expect(numberInWords(100)).toBe("One Hundred");
    expect(numberInWords(1000)).toBe("One Thousand");
  });
  it("groups by lakh and crore", () => {
    expect(numberInWords(125430)).toBe("One Lakh Twenty Five Thousand Four Hundred Thirty");
    expect(numberInWords(10000000)).toBe("One Crore");
    expect(numberInWords(1234567890)).toBe("One Hundred Twenty Three Crore Forty Five Lakh Sixty Seven Thousand Eight Hundred Ninety");
  });
  it("adds paise and rounds to the paisa", () => {
    expect(amountInWords(2500)).toBe("Rupees Two Thousand Five Hundred Only");
    expect(amountInWords("125430.50")).toBe("Rupees One Lakh Twenty Five Thousand Four Hundred Thirty and Fifty Paise Only");
    expect(amountInWords(0.999)).toBe("Rupees One Only");
  });
});
