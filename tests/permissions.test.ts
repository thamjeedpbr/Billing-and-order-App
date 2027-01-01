import { describe, it, expect } from "vitest";
import { PERMISSIONS, PERMISSION_KEYS, DEFAULT_ROLES, READY_ROLES } from "../src/lib/auth/permissions";

describe("permission registry", () => {
  it("has unique keys in module.action form", () => {
    expect(PERMISSION_KEYS.size).toBe(PERMISSIONS.length);
    for (const p of PERMISSIONS) expect(p.key).toMatch(/^[a-z_]+\.[a-z_.]+$/);
  });
  it("cashier can send to kitchen and cancel after prep but not delete sales", () => {
    const cashier = DEFAULT_ROLES.Cashier!;
    expect(cashier("kitchen.cancel_after_prep")).toBe(true);
    expect(cashier("kitchen.confirm_from_counter")).toBe(true);
    expect(cashier("sale.delete")).toBe(false);
  });
  it("repair manager runs repairs and the CRM, nothing else", () => {
    const rm = DEFAULT_ROLES["Repair manager"]!;
    // takes points on a repair bill, but does not hand them out or set the rates (modules/loyalty.md §6a)
    expect(["loyalty.view", "loyalty.redeem", "loyalty.adjust", "loyalty.settings"].map((k) => rm(k))).toEqual([true, true, false, false]);
    for (const k of ["repair.view_all", "repair.create", "repair.assign_technician", "repair.approve_estimate", "repair.edit_price", "repair.deliver", "repair.report.all", "repair.settings", "feedback.follow_up", "feedback.ask", "feedback.view_all_staff", "feedback.report", "sale.add_payment"]) { expect(PERMISSION_KEYS.has(k), k).toBe(true); expect(rm(k), k).toBe(true); }
    for (const k of ["repair.delete", "repair.view_assigned_only", "sale.create", "sale.view", "purchase.view", "purchase.create", "account.view", "user.view", "user.create", "role.view", "role.create", "settings.business", "location.access_all"]) expect(rm(k), k).toBe(false);
  });
  it("every ready-made role exists", () => { for (const r of READY_ROLES) expect(DEFAULT_ROLES[r.name], r.name).toBeTypeOf("function"); });
  it("every default role may connect its own AI assistant; only Admin manages everyone's or signs users out", () => {
    for (const [name, pick] of Object.entries(DEFAULT_ROLES)) {
      expect(pick("ai.connect"), name).toBe(true);
      expect(pick("ai.manage"), name).toBe(name === "Admin");
      expect(pick("user.sign_out"), name).toBe(name === "Admin");
    }
    expect(PERMISSION_KEYS.has("user.sign_out")).toBe(true);
  });
});

describe("sign-in time (Sign out everywhere)", () => {
  const tok = (body: object) => `h.${btoa(JSON.stringify(body)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_")}.s`;
  it("takes the first amr timestamp, which a refresh keeps, else iat", async () => {
    const { signedInAt, signedOutSince } = await import("../src/lib/auth/signin-time");
    expect(signedInAt(tok({ iat: 2000, amr: [{ method: "totp", timestamp: 1500 }, { method: "password", timestamp: 1000 }] }))).toBe(1_000_000);
    expect(signedInAt(tok({ iat: 2000 }))).toBe(2_000_000);
    expect(signedInAt("not-a-jwt")).toBeNull();
    expect(signedOutSince(new Date(1_500_000).toISOString(), 1_000_000)).toBe(true);
    expect(signedOutSince(new Date(1_500_000), 2_000_000)).toBe(false);
    expect(signedOutSince(null, 1_000_000)).toBe(false);
    expect(signedOutSince(new Date(), null)).toBe(false);
  });
});
