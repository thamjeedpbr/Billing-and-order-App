import { describe, it, expect } from "vitest";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BalanceCell, PaymentCell, docHref } from "../src/components/documents/ListCells";

/** The list "Payment" column: paid → amount + Paid; nothing paid → due + Due; part paid → "₹x paid · ₹y due" + Partial, on one line. */
const text = (p: ComponentProps<typeof PaymentCell>) => renderToStaticMarkup(createElement(PaymentCell, p)).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("PaymentCell", () => {
  it("fully paid shows the amount and Paid", () => {
    const t = text({ total: "1500", paid: "1500", sym: "₹" });
    expect(t).toContain("₹1,500.00"); expect(t).toContain("Paid"); expect(t).not.toContain("Due");
  });
  it("nothing paid shows the due and Due", () => {
    const t = text({ total: "300", paid: "0", sym: "₹" });
    expect(t).toContain("₹300.00"); expect(t).toContain("Due"); expect(t).not.toContain("Paid");
  });
  it("part paid shows paid, due and Partial", () => {
    const t = text({ total: "1800", paid: "1500", sym: "₹" });
    expect(t).toMatch(/₹1,500\.00 paid/); expect(t).toMatch(/₹300\.00 due/); expect(t).toContain("Partial");
  });
  it("cancelled / merged shows only the badge", () => {
    expect(text({ total: "300", paid: "0", sym: "₹", status: "cancelled", cancelledLabel: "Merged → INV-1" })).toBe("Merged → INV-1");
  });
  it("returns use refund / credit words", () => {
    expect(text({ total: "200", paid: "0", sym: "₹", kind: "return" })).toContain("Credit open");
    expect(text({ total: "200", paid: "200", sym: "₹", kind: "return" })).toContain("Settled");
  });
});

const bal = (p: ComponentProps<typeof BalanceCell>) => renderToStaticMarkup(createElement(BalanceCell, p)).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
describe("BalanceCell", () => {
  it("customer owing shows Due, or Overdue past the pay term", () => {
    expect(bal({ balance: "300", side: "customer", sym: "₹" })).toBe("₹300.00 Due");
    expect(bal({ balance: "300", side: "customer", sym: "₹", overdue: true })).toBe("₹300.00 Overdue");
  });
  it("advance and settled", () => {
    expect(bal({ balance: "-150", side: "customer", sym: "₹" })).toBe("₹150.00 Advance");
    expect(bal({ balance: "0", side: "supplier", sym: "₹" })).toBe("— Settled");
    expect(bal({ balance: "500", side: "supplier", sym: "₹" })).toBe("₹500.00 We owe");
  });
  it("shows the credit limit under the amount", () => {
    expect(bal({ balance: "300", side: "customer", sym: "₹", limit: "5000" })).toBe("₹300.00 limit ₹5,000.00 Due");
  });
});

describe("docHref", () => {
  it("opens each document where it lives; returns on their bill", () => {
    expect(docHref("sale", 5)).toBe("/sales/5");
    expect(docHref("sale_return", 9, 5)).toBe("/sales/5");
    expect(docHref("purchase_return", 9, 7)).toBe("/purchases/7");
    expect(docHref("sale_return", 9, null)).toBeNull();            // money-only credit note: no page
    expect(docHref("opening_stock", 3)).toBe("/inventory/adjustments/3");
    expect(docHref("production", 4)).toBe("/manufacturing/productions/4");
    expect(docHref("sale_revision", 4)).toBeNull();
  });
});
