import { describe, it, expect } from "vitest";
import { PERMISSIONS, PERMISSION_KEYS, DEFAULT_ROLES } from "../src/lib/auth/permissions";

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
});
