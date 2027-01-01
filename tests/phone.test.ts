import { describe, it, expect } from "vitest";
import { activeCountries, businessCountry, countryByCode, countryById, countryByDialPrefix, countryDefaults, COUNTRIES, newBusinessFields } from "../src/lib/countries";
import { formatPhone, nationalError, normalizePhone, printPhone, waLink, waNumber } from "../src/lib/phone";

/** Country master + mobile numbers (docs/03 §2a, docs/06 §Phone numbers) — no database. */
const AE = countryByCode("AE")!, IN = countryByCode("IN")!, SA = countryByCode("SA")!, GB = countryByCode("GB")!, BH = countryByCode("BH")!;

describe("country master", () => {
  it("has unique ids, codes and dialling codes per country, and every example passes its own rules", () => {
    expect(new Set(COUNTRIES.map((c) => c.id)).size).toBe(COUNTRIES.length);
    expect(new Set(COUNTRIES.map((c) => c.code)).size).toBe(COUNTRIES.length);
    for (const c of COUNTRIES) {
      expect(c.code).toMatch(/^[A-Z]{2}$/);
      expect(c.dialCode).toMatch(/^\d{1,4}$/);
      expect(() => new Intl.DateTimeFormat("en", { timeZone: c.timeZone })).not.toThrow();
      expect(nationalError(c.phoneValidation!.example!, c), c.code).toBeNull();
    }
  });

  it("offers India and the Gulf", () => {
    const codes = activeCountries().map((c) => c.code);
    for (const k of ["IN", "AE", "SA", "QA", "OM", "KW", "BH"]) expect(codes).toContain(k);
  });

  it("a UAE business gets AED, its symbol and Asia/Dubai; Bahrain keeps 3 decimals", () => {
    expect(countryDefaults(AE)).toEqual({ countryId: AE.id, currencyCode: "AED", currencySymbol: "د.إ", currencyPlacement: "before", currencyPrecision: 2, timeZone: "Asia/Dubai" });
    expect(countryDefaults(BH)).toMatchObject({ currencyCode: "BHD", currencyPrecision: 3, timeZone: "Asia/Bahrain" });
    expect(newBusinessFields(IN)).toMatchObject({ currencyCode: "INR", currencySymbol: "₹", timeZone: "Asia/Kolkata", taxLabel1: "GSTIN" });
    expect(newBusinessFields(AE).taxLabel1).not.toBe("GSTIN");
  });

  it("a business without a country is Indian", () => {
    expect(businessCountry(null).code).toBe("IN");
    expect(businessCountry({ countryId: null }).code).toBe("IN");
    expect(businessCountry({ countryId: AE.id }).code).toBe("AE");
    expect(countryById(999_999)).toBeUndefined();
  });

  it("matches the longest dialling code", () => {
    expect(countryByDialPrefix("971501234567")?.code).toBe("AE");
    expect(countryByDialPrefix("966501234567")?.code).toBe("SA");
    expect(countryByDialPrefix("919876543210")?.code).toBe("IN");
  });
});

describe("normalizePhone", () => {
  it("UAE: every way of typing a mobile is stored as +971 and the 9-digit number", () => {
    for (const typed of ["501234567", "050 123 4567", "+971 50 123 4567", "00971501234567", "971501234567", "+971-0501234567"]) {
      expect(normalizePhone(typed, AE), typed).toEqual({ ok: true, value: "+971501234567" });
    }
  });

  it("UAE: wrong length or a number that can't start a UAE mobile is refused with the rule", () => {
    const short = normalizePhone("50123456", AE);
    expect(short.ok).toBe(false);
    if (!short.ok) expect(short.message).toMatch(/9 digits for United Arab Emirates/);
    const bad = normalizePhone("511234567", AE); // 51 is not a UAE mobile prefix
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.message).toMatch(/Not a valid United Arab Emirates/);
    expect(normalizePhone("9876543210", AE).ok).toBe(false); // an Indian number typed without +91
  });

  it("India: 10 digits starting 6–9, with or without 0 / +91", () => {
    for (const typed of ["9876543210", "09876543210", "+91 98765 43210", "919876543210"]) expect(normalizePhone(typed, IN)).toEqual({ ok: true, value: "+919876543210" });
    expect(normalizePhone("5876543210", IN).ok).toBe(false);
    expect(normalizePhone("987654321", IN).ok).toBe(false);
  });

  it("a foreign number typed with + or 00 is kept in E.164 and checked against its own country", () => {
    expect(normalizePhone("+91 98765 43210", AE)).toEqual({ ok: true, value: "+919876543210" });
    expect(normalizePhone("0044 7400 123456", AE)).toEqual({ ok: true, value: "+447400123456" });
    expect(normalizePhone("+966 501234567", AE)).toEqual({ ok: true, value: "+966501234567" });
    expect(normalizePhone("+44 1234", AE).ok).toBe(false);
  });

  it("required / optional / letters", () => {
    expect(normalizePhone("", AE)).toEqual({ ok: true, value: null });
    expect(normalizePhone("  ", AE, { required: true }).ok).toBe(false);
    expect(normalizePhone("50abc4567", AE).ok).toBe(false);
  });
});

describe("display and WhatsApp", () => {
  it("shows the business's +code before a home number and a foreign number with its own", () => {
    expect(formatPhone("501234567", AE)).toBe("+971 501234567");
    expect(formatPhone("+447400123456", AE)).toBe("+44 7400123456");
    expect(formatPhone("+971501234567", AE)).toBe("+971 501234567");
    expect(formatPhone("", AE)).toBe("");
    expect(formatPhone("98765 43210 (home)", IN)).toBe("98765 43210 (home)"); // old free text untouched
  });
  it("printPhone: the number's own country code and its usual grouping (bills)", () => {
    expect(printPhone("+919544446002", SA)).toBe("+91 95444 46002");
    expect(printPhone("+966501234567", SA)).toBe("+966 50 123 4567");
    expect(printPhone("501234567", AE)).toBe("+971 50 123 4567");
    expect(printPhone("+447400123456", SA)).toBe("+44 7400 123456");
    expect(printPhone("98765 43210 (home)", IN)).toBe("98765 43210 (home)");
    expect(printPhone("", SA)).toBe("");
  });

  it("wa.me uses the business's country code — 971 for a UAE shop, never an assumed 91", () => {
    expect(waNumber("501234567", AE)).toBe("971501234567");
    expect(waNumber("0501234567", AE)).toBe("971501234567");
    expect(waNumber("+919876543210", AE)).toBe("919876543210");
    expect(waNumber("9876543210", IN)).toBe("919876543210");
    expect(waNumber("501234567", SA)).toBe("966501234567");
    expect(waNumber("+447400123456", GB)).toBe("447400123456");
    expect(waNumber(null, AE)).toBe("");
    expect(waNumber("+971501234567", AE)).toBe("971501234567");
    expect(waLink("501234567", AE, "Hi there")).toBe("https://wa.me/971501234567?text=Hi%20there");
  });

  it("older values that already carry the code are not given it twice", () => {
    expect(waNumber("919876543210", IN)).toBe("919876543210");
    expect(waNumber("+91 98765 43210", IN)).toBe("919876543210");
    expect(waNumber("00971501234567", AE)).toBe("971501234567");
    expect(waNumber("971501234567", AE)).toBe("971501234567");
  });
});

describe("phone field helpers (no country list)", () => {
  it("the context's India fallback is the master row", async () => {
    const { INDIA } = await import("../src/components/phone/CountryContext");
    expect(INDIA).toEqual(IN);
  });
  it("checkNational / joinPhone: every number is joined with its country code", async () => {
    const { checkNational, joinPhone } = await import("../src/lib/phone-core");
    expect(checkNational("050 123 4567", AE)).toEqual({ ok: true, value: "501234567" });
    expect(checkNational("", AE, { required: true }).ok).toBe(false);
    expect(joinPhone("501234567", AE)).toBe("+971501234567");
    expect(joinPhone("501234567", SA)).toBe("+966501234567");
    // what the field submits for another country is stored by the server as that country's E.164
    expect(normalizePhone(joinPhone("501234567", SA), IN)).toEqual({ ok: true, value: "+966501234567" });
  });

  it("showPhone (browser, list-free) splits the business's own code and leaves placeholders", async () => {
    const { showPhone } = await import("../src/lib/phone-core");
    expect(showPhone("+919876543210", IN)).toBe("+91 9876543210");
    expect(showPhone("9876543210", IN)).toBe("+91 9876543210");
    expect(showPhone("+447400123456", IN)).toBe("+447400123456");
    expect(showPhone("0000000000", IN)).toBe("0000000000");
    expect(showPhone("-", IN)).toBe("-");
  });
});
