import { describe, expect, it } from "vitest";
import { isPhoneUa, phoneSaleHref } from "@/lib/phone-sale";

const to = (q: string) => phoneSaleHref(new URLSearchParams(q));

describe("POS addresses on a phone", () => {
  it("open the same thing on the bill screen", () => {
    expect(to("")).toBe("/sales/new");
    expect(to("customer=5")).toBe("/sales/new?contactId=5");
    expect(to("draftId=12")).toBe("/sales/12/edit");
    expect(to("edit=12&customer=5")).toBe("/sales/12/edit");
    expect(to("imei=35 123%261")).toBe("/sales/new?imei=35+123%261");
  });
  it("ignore ids that are not ids", () => {
    expect(to("draftId=../x")).toBe("/sales/new");
    expect(to("customer=-1")).toBe("/sales/new");
  });
  it("knows a phone from a tablet or PC", () => {
    expect(isPhoneUa("Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36")).toBe(true);
    expect(isPhoneUa("Mozilla/5.0 (Linux; Android 14; SM-X200) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36")).toBe(false);
    expect(isPhoneUa("Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1")).toBe(false);
    expect(isPhoneUa("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36")).toBe(false);
    expect(isPhoneUa(null)).toBe(false);
  });
});
