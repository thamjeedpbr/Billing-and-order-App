import { describe, expect, it } from "vitest";
import { cleanAmount, multiPayLines, multiPayState, type MultiPayRow } from "../src/lib/payments/multi-pay";
import { payLinesOf, splitField } from "../src/lib/payments/split";

const row = (id: number, kind: string, amount: string): MultiPayRow => ({ paymentMethodId: id, kind, accountId: id * 10, amount, referenceNo: "" });

describe("multi-pay sums", () => {
  it("cash 100 + UPI 900 covers a bill of 1000", () => {
    const rows = [row(1, "cash", "100"), row(2, "upi", "900"), row(3, "card", "")];
    const s = multiPayState(rows, 1000);
    expect([s.left.toFixed(2), s.change.toFixed(2), s.over.toFixed(2)]).toEqual(["0.00", "0.00", "0.00"]);
    expect(multiPayLines(rows, 1000).map((l) => [l.paymentMethodId, l.amount, l.tendered])).toEqual([[1, "100.00", ""], [2, "900.00", ""]]);
  });
  it("extra cash is change and is not recorded", () => {
    const rows = [row(1, "cash", "500"), row(2, "upi", "700")];
    expect(multiPayState(rows, 1000).change.toFixed(2)).toBe("200.00");
    expect(multiPayLines(rows, 1000).map((l) => [l.amount, l.tendered])).toEqual([["300.00", "500.00"], ["700.00", ""]]);
  });
  it("too much UPI is a mistake, even with a little cash", () => {
    const s = multiPayState([row(1, "cash", "100"), row(2, "upi", "1200")], 1000);
    expect([s.over.toFixed(2), s.change.toFixed(2)]).toEqual(["300.00", "0.00"]);
  });
  it("money going out never gives change", () => {
    expect(multiPayState([row(1, "cash", "1200")], 1000, { paying: true }).over.toFixed(2)).toBe("200.00");
  });
  it("dues keep the extra as an advance", () => {
    const rows = [row(1, "cash", "800"), row(2, "upi", "400")];
    expect(multiPayState(rows, 1000, { allowAdvance: true }).advance.toFixed(2)).toBe("200.00");
    expect(multiPayLines(rows, 1000, { allowAdvance: true }).map((l) => l.amount)).toEqual(["800.00", "400.00"]);
  });
  it("adds cents exactly", () => {
    expect(multiPayState([row(1, "cash", "0.1"), row(2, "upi", "0.2")], "0.3").left.toFixed(2)).toBe("0.00");
  });
  it("cleans what is typed", () => {
    expect([cleanAmount("₹1,000"), cleanAmount("1.2.345"), cleanAmount("007"), cleanAmount(".")]).toEqual(["1000", "1.23", "7", "."]);
  });
});

describe("split on the server", () => {
  const one = { paymentMethodId: 1, accountId: null, referenceNo: null };
  it("no split: the one method pays it all", () => expect(payLinesOf(null, 50, one)).toEqual([{ ...one, amount: 50 }]));
  it("reads a form's JSON and refuses a split that does not add up", () => {
    const split = splitField.parse(JSON.stringify([{ paymentMethodId: 1, amount: "100.00", tendered: "", referenceNo: "" }, { paymentMethodId: 2, accountId: 5, amount: "900", referenceNo: "UTR1" }]));
    expect(payLinesOf(split, 1000, one).map((l) => l.amount)).toEqual([100, 900]);
    expect(() => payLinesOf(split, 900, one)).toThrow(/add up to 1000.00/);
  });
  it("empty means no split; zero lines and junk are refused", () => {
    expect(splitField.parse("")).toBeNull();
    expect(splitField.safeParse([{ paymentMethodId: 1, amount: 0 }]).success).toBe(false);
    expect(splitField.safeParse("{oops").success).toBe(false);
  });
});
