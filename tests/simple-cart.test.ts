import { describe, expect, it } from "vitest";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Decimal from "decimal.js";
import { SimpleCart } from "@/components/pos/simple/SimpleCart";
import type { Line } from "@/components/pos/types";

const line = (name: string): Line => ({ key: name, variationId: 1, name, sku: "", unit: "pcs", quantity: 1, unitPrice: 10, discountType: "", discountValue: 0, taxCategoryId: null, taxRate: 0, soldByWeight: false, requiresProcessing: false, note: "" });
const no = () => {};
const show = (lines: Line[], ghost: ComponentProps<typeof SimpleCart>["ghost"] = null) => {
  const h = renderToStaticMarkup(createElement(SimpleCart, {
    lines, ghost, sym: "₹", customer: null, total: new Decimal(0), discount: { type: "", value: "", subtotal: "0", roundToWhole: false, canEdit: false, onChange: no }, onDiscount: no, isKitchenCart: false, isFuture: false, laterLabel: "", busy: false, canPark: false,
    onLineTap: no, onRemove: no, onUndo: no, onCustomer: no, onPay: no, onSend: no, onPark: no, onStartAgain: no,
  }));
  return [...h.matchAll(/>(First|Second|Third)</g)].map((m) => m[1]);
};

describe("Simple POS cart", () => {
  it("shows the newest item at the top and leaves the bill's own order alone", () => {
    const lines = [line("First"), line("Second"), line("Third")];
    expect(show(lines)).toEqual(["Third", "Second", "First"]);
    expect(lines.map((l) => l.name)).toEqual(["First", "Second", "Third"]);
  });
  it("a removed item keeps its place", () => {
    expect(show([line("First"), line("Third")], { line: line("Second"), index: 1 })).toEqual(["Third", "Second", "First"]);
  });
});
