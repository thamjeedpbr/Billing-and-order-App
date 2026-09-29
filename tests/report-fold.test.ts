import { describe, it, expect } from "vitest";
import { foldColumns, statusTone } from "../src/lib/reports/fold";
import type { Column } from "../src/lib/reports/types";

describe("report column folding (screen only)", () => {
  const sales: Column[] = [
    { key: "doc_date", label: "Date", kind: "datetime" }, { key: "doc_no", label: "Invoice", kind: "mono", href: "_href" },
    { key: "customer", label: "Customer", href: "_chref" }, { key: "mobile", label: "Mobile", kind: "mono" },
    { key: "location", label: "Location" }, { key: "grand_total", label: "Total", kind: "money" }, { key: "payment_status", label: "Payment" },
  ];
  it("puts the date under the bill no. and the mobile under the customer", () => {
    const f = foldColumns(sales);
    expect(f.map((c) => c.key)).toEqual(["doc_no", "customer", "location", "grand_total", "payment_status"]);
    expect(f.find((c) => c.key === "doc_no")!.sub.map((c) => c.key)).toEqual(["doc_date"]);
    expect(f.find((c) => c.key === "customer")!.sub.map((c) => c.key)).toEqual(["mobile"]);
  });
  it("never folds amounts, and leaves a report without a host alone", () => {
    const f = foldColumns([{ key: "day", label: "Day", kind: "date" }, { key: "sales", label: "Sales", kind: "money" }, { key: "doc_date", label: "Date", kind: "datetime" }]);
    expect(f.map((c) => c.key)).toEqual(["day", "sales", "doc_date"]);
    expect(foldColumns([{ key: "product", label: "Product" }, { key: "sku", label: "SKU", kind: "money" }]).map((c) => c.key)).toEqual(["product", "sku"]);
  });
  it("status words get tones; other columns don't", () => {
    expect(statusTone({ key: "payment_status", label: "" }, "partial")).toBe("amber");
    expect(statusTone({ key: "status", label: "" }, "Cancelled")).toBe("red");
    expect(statusTone({ key: "status", label: "" }, "whatever")).toBe("neutral");
    expect(statusTone({ key: "location", label: "" }, "paid")).toBeNull();
  });
});
