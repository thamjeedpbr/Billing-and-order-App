import { describe, expect, it } from "vitest";
import { nationalLine } from "@/lib/print/build/sale";

/** The Saudi national address on one line (print/build/sale.ts): Arabic commas, no repeats, no tatweel. */
describe("nationalLine", () => {
  it("Arabic address: one line, the district printed once, Arabic additional no.", () => {
    expect(nationalLine({ building: "3123", street: "طـريـق الـمـلـك فـهـد", district: "درب الإبـل", city: "درب الإبل", postalZone: "39994", additional: "6880" }))
      .toBe("3123 طريق الملك فهد، درب الإبل، 39994، الرقم الإضافي 6880");
  });
  it("English address stays English", () => {
    expect(nationalLine({ building: "1234", street: "King Fahd Road", district: "Al Olaya", city: "Riyadh", postalZone: "12345", additional: "" }))
      .toBe("1234 King Fahd Road, Al Olaya, Riyadh, 12345");
  });
});
