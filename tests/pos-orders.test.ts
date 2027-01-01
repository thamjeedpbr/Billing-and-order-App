import { describe, expect, it } from "vitest";
import { DEFAULT_POS_ORDERS, orderButtons, orderSlips, posOrdersOf, stationPrints, upiLink, type PosOrders } from "@/lib/pos-orders";
import { counterState } from "@/lib/orders";

/** Settings › POS settings (docs/43): what the choices mean, and the buttons of an order card on both POS screens. */
const cfg = (o: Partial<PosOrders> = {}): PosOrders => ({ ...DEFAULT_POS_ORDERS, button: "beside", ...o });
const order = (o: object = {}) => ({ type: "sales_order", status: "confirmed", kitchenStatus: "pending", paid: "0", total: "100", ...o }) as never;
const ALL = { weigh: true, readyKitchen: true, readyPlain: true, billEarly: false };

describe("POS settings: orders", () => {
  it("nothing saved, or something no longer valid, is the POS as it was", () => {
    expect(posOrdersOf(null)).toEqual(DEFAULT_POS_ORDERS);
    expect(posOrdersOf({ pos: { orders: { button: "sideways" } } })).toEqual(DEFAULT_POS_ORDERS);
    expect(posOrdersOf({ pos: { orders: { button: "only", heading: "Estimate" } } })).toEqual({ ...DEFAULT_POS_ORDERS, button: "only", heading: "Estimate" });
  });
  it("with the button off no slip prints here and the kitchen's printer works as before", () => {
    expect(orderSlips(DEFAULT_POS_ORDERS)).toEqual({ bill: false, kot: false });
    expect(stationPrints({ ...DEFAULT_POS_ORDERS, kot: "off" })).toBe(true);
  });
  it("the kitchen slip prints in one place only", () => {
    for (const kot of ["off", "kitchen", "counter"] as const) expect([orderSlips(cfg({ kot })).kot, stationPrints(cfg({ kot }))]).toEqual([kot === "counter", kot === "kitchen"]);
  });
  it("the pay code carries the amount still due, and is not there when nothing is", () => {
    expect(upiLink({ upiId: "shop@bank", name: "Tea & Co", amount: 120.5, note: "Token 12" })).toBe("upi://pay?pa=shop%40bank&pn=Tea%20%26%20Co&am=120.50&cu=INR&tn=Token%2012");
    expect(upiLink({ upiId: "shop@bank", name: "x", amount: 0, note: "" })).toBeNull();
    expect(upiLink({ upiId: null, name: "x", amount: 5, note: "" })).toBeNull();
  });
});

describe("an order card's buttons", () => {
  it("preparing: Ready, and PAY any time; no Completed yet", () => {
    expect(orderButtons(order(), cfg(), ALL)).toMatchObject({ middle: "ready", pay: true, complete: false });
  });
  it("Weigh only for what is sold by weight, unless the shop says always or never", () => {
    expect(orderButtons(order({ toWeigh: true }), cfg(), ALL).middle).toBe("weigh");
    expect(orderButtons(order({ toWeigh: false, atStation: true }), cfg(), ALL).middle).toBe("ready");
    expect(orderButtons(order({ toWeigh: false, atStation: true }), cfg({ weigh: "always" }), ALL).middle).toBe("weigh");
    expect(orderButtons(order({ toWeigh: true }), cfg({ weigh: "never" }), ALL).middle).toBe("ready");
  });
  it("an item still to weigh is not paid before its weight is known", () => {
    expect(orderButtons(order({ toWeigh: true }), cfg(), ALL).pay).toBe(false);
  });
  it("ready and unpaid: PAY only. Paid: PAY is gone and Completed is there", () => {
    expect(orderButtons(order({ status: "ready", kitchenStatus: "ready" }), cfg(), ALL)).toMatchObject({ state: "ready", middle: null, pay: true, complete: false });
    expect(orderButtons(order({ status: "invoiced", kitchenStatus: "ready" }), cfg(), ALL)).toMatchObject({ state: "ready_paid", middle: null, pay: false, complete: true });
  });
  it("paid while it is still being made stays preparing until Ready", () => {
    const o = order({ status: "invoiced", kitchenStatus: "pending" });
    expect(counterState(o)).toBe("preparing_paid");
    expect(orderButtons(o, cfg(), ALL)).toMatchObject({ middle: "ready", pay: false, complete: false });
  });
  it("somebody who may not mark ready can still take the money", () => {
    expect(orderButtons(order(), cfg(), { weigh: false, readyKitchen: false, readyPlain: false, billEarly: false })).toMatchObject({ middle: null, pay: true });
  });
});
