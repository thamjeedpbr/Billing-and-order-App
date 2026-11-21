import { describe, it, expect } from "vitest";
import { isOpenNow, normaliseOrigin, offerError, offerPrice, originAllowed, storeSettings, looksLikeStoreKey, KEY_PREFIX } from "../src/lib/store/rules";
import { storeOpenApi } from "../src/lib/store/openapi";
import { ROUTES, matchRoute } from "../src/lib/store/routes";
import { DEFAULT_ROLES, PERMISSION_KEYS, PERMISSION_SPLITS } from "../src/lib/auth/permissions";
import { OPTIONAL_MODULES } from "../src/lib/modules/registry";
import { newToken } from "../src/lib/mcp/tokens";

/** docs/27 — the Online store's pure rules: allowed web addresses, offers, settings, opening hours, the API contract. */

describe("allowed web addresses (CORS)", () => {
  it("keeps the origin a browser sends", () => {
    expect(normaliseOrigin("https://Shop.Example.com/products?x=1", "live")).toEqual({ ok: true, origin: "https://shop.example.com" });
    expect(normaliseOrigin("shop.example.com", "live")).toEqual({ ok: true, origin: "https://shop.example.com" });
    expect(normaliseOrigin("https://shop.example.com:443", "live")).toEqual({ ok: true, origin: "https://shop.example.com" });
    expect(normaliseOrigin("https://shop.example.com:8443", "live")).toEqual({ ok: true, origin: "https://shop.example.com:8443" });
  });
  it("refuses what a browser never sends or a live shop shouldn't use", () => {
    expect(normaliseOrigin("http://shop.example.com", "live").ok).toBe(false);
    expect(normaliseOrigin("http://localhost:5173", "live").ok).toBe(false);
    expect(normaliseOrigin("https://*.example.com", "live").ok).toBe(false);
    expect(normaliseOrigin("shop", "live").ok).toBe(false);
    expect(normaliseOrigin("ftp://shop.example.com", "live").ok).toBe(false);
    expect(normaliseOrigin("https://me:pw@shop.example.com", "live").ok).toBe(false);
    expect(normaliseOrigin("", "live").ok).toBe(false);
  });
  it("test keys may use a developer's own machine", () => {
    expect(normaliseOrigin("http://localhost:5173", "test")).toEqual({ ok: true, origin: "http://localhost:5173" });
    expect(originAllowed("http://localhost:3001", [], "test")).toBe(true);
    expect(originAllowed("http://127.0.0.1:8080", [], "test")).toBe(true);
    expect(originAllowed("http://localhost:3001", [], "live")).toBe(false);
  });
  it("matches exactly — no prefixes, no look-alikes", () => {
    const list = ["https://shop.example.com"];
    expect(originAllowed("https://shop.example.com", list, "live")).toBe(true);
    expect(originAllowed("https://shop.example.com.evil.io", list, "live")).toBe(false);
    expect(originAllowed("https://www.shop.example.com", list, "live")).toBe(false);
    expect(originAllowed("http://shop.example.com", list, "live")).toBe(false);
    expect(originAllowed("null", list, "test")).toBe(false);
  });
});

describe("offers", () => {
  const pct = { offerKind: "percent" as const, offerValue: "10", offerFrom: "2026-11-20", offerTo: "2026-11-25" };
  it("% off between its dates, both days included", () => {
    expect(offerPrice("200", pct, "2026-11-20")).toBe("180.00");
    expect(offerPrice("200", pct, "2026-11-25")).toBe("180.00");
    expect(offerPrice("200", pct, "2026-11-19")).toBeNull();
    expect(offerPrice("200", pct, "2026-11-26")).toBeNull();
  });
  it("a fixed price replaces the price, only when lower; rounding with the currency's decimals", () => {
    const fixed = { offerKind: "price" as const, offerValue: "149.5", offerFrom: null, offerTo: null };
    expect(offerPrice("199", fixed, "2030-01-01")).toBe("149.50");
    expect(offerPrice("120", fixed, "2030-01-01")).toBeNull();
    expect(offerPrice("99.99", { ...pct, offerValue: "33.333" }, "2026-11-21")).toBe("66.66");
    expect(offerPrice("10", { ...pct, offerValue: "15" }, "2026-11-21", 3)).toBe("8.500");
  });
  it("no offer, no offer price", () => {
    expect(offerPrice("100", { offerKind: null, offerValue: null, offerFrom: null, offerTo: null }, "2026-11-21")).toBeNull();
  });
  it("checks what is typed", () => {
    expect(offerError({ offerKind: "price", offerValue: "100", offerFrom: null, offerTo: null }, 3)?.field).toBe("offerKind");
    expect(offerError({ offerKind: "percent", offerValue: "100", offerFrom: null, offerTo: null }, 3)?.field).toBe("offerValue");
    expect(offerError({ offerKind: "percent", offerValue: "", offerFrom: null, offerTo: null }, 1)?.field).toBe("offerValue");
    expect(offerError({ offerKind: "percent", offerValue: "10", offerFrom: "2026-12-02", offerTo: "2026-12-01" }, 1)?.field).toBe("offerTo");
    expect(offerError({ offerKind: "price", offerValue: "90", offerFrom: null, offerTo: null }, 1)).toBeNull();
  });
});

describe("store settings", () => {
  it("fills defaults and drops what doesn't fit", () => {
    const st = storeSettings({ ecommerce: { live: true, primaryColor: "red", hours: [{ day: 5, closed: true, open: "25:00", close: "10:00" }], delivery: { charge: "-4" }, showStock: "maybe", junk: 1 } });
    expect(st.live).toBe(true);
    expect(st.primaryColor).toBe("#2563eb");
    expect(st.hours).toHaveLength(7);
    expect(st.hours[5]).toEqual({ day: 5, closed: true, open: "09:00", close: "10:00" });
    expect(st.delivery.charge).toBe("");
    expect(st.showStock).toBe("status");
    expect((st as Record<string, unknown>).junk).toBeUndefined();
    expect(storeSettings(null).live).toBe(false);
  });
  it("open now — in the business's time zone, through midnight", () => {
    const hours = storeSettings({}).hours.map((h) => ({ ...h, open: "18:00", close: "02:00" }));
    // 2026-11-21 is a Saturday; 23:30 and 01:30 in Kolkata (UTC+5:30)
    expect(isOpenNow(hours, "Asia/Kolkata", new Date("2026-11-21T18:00:00Z"))).toBe(true);
    expect(isOpenNow(hours, "Asia/Kolkata", new Date("2026-11-21T20:00:00Z"))).toBe(true);
    expect(isOpenNow(hours, "Asia/Kolkata", new Date("2026-11-21T06:00:00Z"))).toBe(false);
    const sundayShut = hours.map((h) => (h.day === 6 ? { ...h, closed: true } : h));
    expect(isOpenNow(sundayShut, "Asia/Kolkata", new Date("2026-11-21T20:00:00Z"))).toBe(false); // Saturday's evening is shut, so its night is too
  });
});

describe("Store API contract", () => {
  it("every route is in the OpenAPI file and back", () => {
    const spec = storeOpenApi("https://erp.example.com");
    const fromSpec = Object.entries(spec.paths).flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${p}`)).sort();
    const fromRoutes = ROUTES.map((r) => `${r.method} ${r.path}`).sort();
    expect(fromRoutes).toEqual(fromSpec);
    expect(spec.servers[0]!.url).toBe("https://erp.example.com/api/store/v1");
  });
  it("routes match their segments", () => {
    expect(matchRoute("GET", ["products", "12"])?.params).toEqual(["12"]);
    expect(matchRoute("GET", ["products"])?.route.path).toBe("/products");
    expect(matchRoute("POST", ["products"])).toBeNull();
    expect(matchRoute("GET", ["products", "12", "x"])).toBeNull();
  });
  it("keys look like keys", () => {
    expect(looksLikeStoreKey(newToken(KEY_PREFIX.live))).toBe(true);
    expect(looksLikeStoreKey(newToken(KEY_PREFIX.test))).toBe(true);
    expect(looksLikeStoreKey(newToken("bo_pat_"))).toBe(false);
  });
  it("the module and its permissions are registered", () => {
    expect(OPTIONAL_MODULES).toContain("ecommerce");
    for (const k of ["ecommerce.view", "ecommerce.settings", "ecommerce.catalog", "ecommerce.banners", "ecommerce.checkout", "ecommerce.block_number", "ecommerce.payments", "ecommerce.refund", "ecommerce.keys"]) expect(PERMISSION_KEYS.has(k)).toBe(true);
    // docs/27 §7f: the broad key is retired; its replacements are real keys and never the dangerous ones
    expect(PERMISSION_KEYS.has("ecommerce.manage")).toBe(false);
    for (const k of PERMISSION_SPLITS["ecommerce.manage"]!) expect(PERMISSION_KEYS.has(k)).toBe(true);
    expect(PERMISSION_SPLITS["ecommerce.manage"]).not.toContain("ecommerce.payments");
    for (const k of ["ecommerce.payments", "ecommerce.refund", "ecommerce.keys"]) expect(DEFAULT_ROLES.Manager!(k)).toBe(false);
    expect(DEFAULT_ROLES.Manager!("ecommerce.catalog")).toBe(true);
  });
});
