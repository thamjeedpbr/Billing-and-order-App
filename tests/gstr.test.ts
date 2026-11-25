import { describe, it, expect } from "vitest";
import { buildGstr1, buildGstr3b, docSeries, gstr1Json, ownStateOf, uqcOf, type InLine, type OutLine } from "@/lib/gst/returns";
import { parsePeriod, periodOptions } from "@/lib/gst/period";
import { stateCode, stateLabel, validGstin } from "@/lib/gst/states";

/** Append the GSTN check character to 14 characters (same rule as validGstin). */
function withCheck(g14: string) {
  const C = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"; let sum = 0;
  for (let i = 0; i < 14; i++) { const p = C.indexOf(g14[i]!) * (i % 2 ? 2 : 1); sum += Math.floor(p / 36) + (p % 36); }
  return g14 + C[(36 - (sum % 36)) % 36];
}
const OURS = withCheck("32ABCDE1234F1Z"); // Kerala
const MH = "27AAPFU0939F1ZV", KA = "29AAGCB7383J1Z4"; // published examples

const base: Omit<OutLine, "docId" | "docNo" | "taxable" | "cgst" | "sgst" | "igst" | "rate"> = {
  kind: "sale", date: "2026-10-05", docValue: "0", party: "Walk-in", gstType: "unregistered", gstin: null, partyState: null, ownState: "32",
  hsn: "1006", product: "Rice", unit: "kg", qty: "10", cess: "0", category: "GST 5%",
};
const L = (o: Partial<OutLine> & Pick<OutLine, "docId" | "docNo">): OutLine => ({ ...base, taxable: "0", cgst: "0", sgst: "0", igst: "0", rate: "0", ...o });

describe("GST states and GSTINs", () => {
  it("reads codes and names, and checks the GSTIN check digit", () => {
    expect(stateCode("Kerala")).toBe("32"); expect(stateCode("3")).toBe("03"); expect(stateCode("32")).toBe("32"); expect(stateCode("Orissa")).toBe("21"); expect(stateCode("Atlantis")).toBeNull();
    expect(stateLabel("29")).toBe("29-Karnataka");
    expect(validGstin(MH)).toBe(true); expect(validGstin(KA)).toBe(true); expect(validGstin(OURS)).toBe(true);
    expect(validGstin("27AAPFU0939F1ZW")).toBe(false); expect(validGstin("27AAPFU0939F1Z")).toBe(false); expect(validGstin(null)).toBe(false);
    expect(ownStateOf(null, OURS)).toBe("32"); expect(ownStateOf("33", OURS)).toBe("33"); expect(ownStateOf(null, null)).toBeNull();
  });
  it("maps units to UQC; SAC codes are NA", () => {
    expect(uqcOf("pcs", "8517")).toBe("PCS"); expect(uqcOf("kg", "1006")).toBe("KGS"); expect(uqcOf("L", null)).toBe("LTR");
    expect(uqcOf("plate", "2106")).toBe("OTH"); expect(uqcOf("pcs", "998714")).toBe("NA");
  });
});

describe("return periods", () => {
  it("months and GST quarters", () => {
    expect(parsePeriod("m:2026-10")).toMatchObject({ from: "2026-10-01", to: "2026-10-31", fp: "102026", label: "Oct 2026" });
    expect(parsePeriod("m:2028-02")?.to).toBe("2028-02-29");
    expect(parsePeriod("q:2026-01")).toMatchObject({ from: "2026-01-01", to: "2026-03-31", fp: "032026" });
    expect(parsePeriod("q:2026-10")).toMatchObject({ from: "2026-10-01", to: "2026-12-31", fp: "122026", label: "Oct–Dec 2026 (quarter)" });
    expect(parsePeriod("q:2026-11")).toBeNull(); // quarters start in Jan, Apr, Jul, Oct
    expect(parsePeriod("q:2026-02")).toBeNull(); expect(parsePeriod("2026-10")).toBeNull(); expect(parsePeriod("m:2026-13")).toBeNull();
  });
  it("offers 18 months and 6 quarters, defaulting to last month", () => {
    const p = periodOptions("2026-01-15");
    expect(p.default).toBe("m:2025-12");
    expect(p.options[0]!.value).toBe("m:2026-01");
    expect(p.options.filter((o) => o.value.startsWith("q:")).map((o) => o.value).slice(0, 3)).toEqual(["q:2026-01", "q:2025-10", "q:2025-07"]);
    expect(p.options).toHaveLength(24);
  });
});

describe("GSTR-1 tables", () => {
  const lines: OutLine[] = [
    // B2B intra: 1000 at 18 %, plus a nil-rated line on the same invoice
    L({ docId: 1, docNo: "INV-26-0001", docValue: "1180", party: "Kochi Traders", gstType: "regular", gstin: withCheck("32AAACK1234A1Z"), partyState: "32", hsn: "8517", product: "Phone", unit: "pcs", qty: "1", taxable: "1000", cgst: "90", sgst: "90", rate: "18", category: "GST 18%" }),
    L({ docId: 1, docNo: "INV-26-0001", docValue: "1180", party: "Kochi Traders", gstType: "regular", gstin: withCheck("32AAACK1234A1Z"), partyState: "32", hsn: "0701", product: "Potato", qty: "2", taxable: "50", rate: "0", category: "GST 0% (Nil)" }),
    // B2B inter (Maharashtra)
    L({ docId: 2, docNo: "INV-26-0002", docValue: "2240", party: "Pune Retail", gstType: "regular", gstin: MH, partyState: null, hsn: "8517", product: "Phone", unit: "pcs", qty: "2", taxable: "2000", igst: "240", rate: "12" }),
    // B2CL: unregistered, inter, over ₹1 lakh
    L({ docId: 3, docNo: "INV-26-0003", docValue: "118000", party: "Ravi", partyState: "Karnataka", hsn: "8471", product: "Laptop", unit: "pcs", qty: "1", taxable: "100000", igst: "18000", rate: "18" }),
    // Small B2C bills, summed per customer (synthetic id), intra at 5 % and 12 %
    L({ docId: -1, docNo: "Small B2C bills", taxable: "2000", cgst: "50", sgst: "50", rate: "5" }),
    L({ docId: -1, docNo: "Small B2C bills", hsn: "2106", product: "Snacks", unit: "plate", qty: "4", taxable: "400", cgst: "24", sgst: "24", rate: "12" }),
    // their credit note nets into B2CS
    L({ docId: -2, kind: "credit", docNo: "Credit notes on small B2C bills", taxable: "200", cgst: "5", sgst: "5", rate: "5" }),
    // small inter-state B2C → B2CS INTER, Karnataka
    L({ docId: 4, docNo: "INV-26-0004", docValue: "1120", party: "Anu", partyState: "29", taxable: "1000", igst: "50", rate: "5" }),
    // exempt to an unregistered buyer → Table 8 exempted
    L({ docId: -1, docNo: "Small B2C bills", hsn: "0401", product: "Milk", unit: "L", qty: "20", taxable: "600", rate: "0", category: "Exempt" }),
    // export without payment (category 18 %, no tax)
    L({ docId: 5, docNo: "INV-26-0005", docValue: "5000", party: "Dubai Co", gstType: "export", partyState: null, hsn: "8517", product: "Phone", unit: "pcs", qty: "1", taxable: "5000", rate: "18" }),
    // credit note to the registered intra buyer
    L({ docId: 6, kind: "credit", docNo: "CN-26-0001", docValue: "118", party: "Kochi Traders", gstType: "regular", gstin: withCheck("32AAACK1234A1Z"), partyState: "32", hsn: "8517", product: "Phone", unit: "pcs", qty: "0.1", taxable: "100", cgst: "9", sgst: "9", rate: "18" }),
    // no HSN, and an inter-state bill with no place of supply
    L({ docId: 7, docNo: "INV-26-0007", docValue: "105", party: "Stranger", partyState: null, hsn: null, product: "Mystery", taxable: "100", igst: "5", rate: "5" }),
  ];
  const docs = docSeries([
    { kind: "sale", docNo: "INV-26-0001", cancelled: false }, { kind: "sale", docNo: "INV-26-0007", cancelled: false }, { kind: "sale", docNo: "INV-26-0006", cancelled: true },
    { kind: "sale", docNo: "INV-26-S1-0003", cancelled: false }, { kind: "credit", docNo: "CN-26-0001", cancelled: false },
  ]);
  const r = buildGstr1(lines, docs, { gstin: OURS });

  it("sorts invoices into B2B, B2CL, exports and credit notes", () => {
    expect(r.b2b.map((i) => i.no)).toEqual(["INV-26-0001", "INV-26-0002"]);
    expect(r.b2b[0]).toMatchObject({ pos: "32", inter: false, invTyp: "R", items: [{ rt: 18, txval: 1000, camt: 90, samt: 90, iamt: 0 }] }); // the nil line is not an item
    expect(r.b2b[1]).toMatchObject({ pos: "27", inter: true, items: [{ rt: 12, txval: 2000, iamt: 240 }] }); // place from the GSTIN
    expect(r.b2cl).toHaveLength(1); expect(r.b2cl[0]).toMatchObject({ pos: "29", value: 118000 });
    expect(r.exp).toHaveLength(1); expect(r.exp[0]).toMatchObject({ expTyp: "WOPAY", items: [{ rt: 18, txval: 5000, iamt: 0 }] });
    expect(r.cdnr.map((i) => i.no)).toEqual(["CN-26-0001"]); expect(r.cdnur).toHaveLength(0);
  });
  it("sums B2C others per place and rate, net of their credit notes", () => {
    const k = (t: string, pos: string, rt: number) => r.b2cs.find((x) => x.splyTy === t && x.pos === pos && x.rt === rt);
    expect(k("INTRA", "32", 5)).toMatchObject({ txval: 1800, camt: 45, samt: 45 });
    expect(k("INTRA", "32", 12)).toMatchObject({ txval: 400, camt: 24 });
    expect(k("INTER", "29", 5)).toMatchObject({ txval: 1000, iamt: 50 });
  });
  it("puts 0 % lines in Table 8 and every line in the HSN tabs", () => {
    expect(r.nil).toEqual([{ splyTy: "INTRAB2B", nil: 50, expt: 0, ngsup: 0 }, { splyTy: "INTRAB2C", nil: 0, expt: 600, ngsup: 0 }]);
    const phoneB2b = r.hsnB2b.find((h) => h.hsn === "8517" && h.rt === 18)!;
    expect(phoneB2b).toMatchObject({ uqc: "PCS", qty: 0.9, txval: 900, camt: 81 }); // invoice − credit note
    expect(r.hsnB2b.find((h) => h.hsn === "0701")).toMatchObject({ rt: 0, txval: 50 });
    expect(r.hsnB2c.find((h) => h.hsn === "0401")).toMatchObject({ uqc: "LTR", qty: 20, txval: 600 });
    expect(r.hsnB2c.find((h) => h.hsn === "8517")).toMatchObject({ txval: 5000 }); // the export
  });
  it("lists what would make the portal reject the file", () => {
    const p = r.issues.map((i) => i.problem).join("\n");
    expect(p).toMatch(/Mystery/); // no HSN
    expect(r.issues.some((i) => i.docNo === "INV-26-0007" && /place of supply unknown/.test(i.problem))).toBe(true);
    expect(buildGstr1([], [], { gstin: null }).issues[0]!.problem).toMatch(/no GSTIN/);
  });
  it("counts document series with their cancellations", () => {
    expect(r.docs).toEqual([
      { nature: 1, label: "Invoices for outward supply", from: "INV-26-0001", to: "INV-26-0007", total: 3, cancelled: 1 },
      { nature: 1, label: "Invoices for outward supply", from: "INV-26-S1-0003", to: "INV-26-S1-0003", total: 1, cancelled: 0 },
      { nature: 5, label: "Credit note", from: "CN-26-0001", to: "CN-26-0001", total: 1, cancelled: 0 },
    ]);
  });
  it("writes the portal JSON", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the portal JSON has many shapes; the assertions check them
    const j = gstr1Json(r, OURS, "102026") as Record<string, any>;
    expect(j).toMatchObject({ gstin: OURS, fp: "102026" });
    expect(j.b2b[0]).toMatchObject({ inv: [{ inum: "INV-26-0001", idt: "05-10-2026", val: 1180, pos: "32", rchrg: "N", inv_typ: "R", itms: [{ num: 1, itm_det: { txval: 1000, rt: 18, camt: 90, samt: 90, csamt: 0 } }] }] });
    expect(j.b2b[0].inv[0].itms[0].itm_det.iamt).toBeUndefined();
    expect(j.b2b[1].inv[0].itms[0].itm_det).toEqual({ txval: 2000, rt: 12, iamt: 240, csamt: 0 });
    expect(j.b2cl).toEqual([{ pos: "29", inv: [{ inum: "INV-26-0003", idt: "05-10-2026", val: 118000, itms: [{ num: 1, itm_det: { txval: 100000, rt: 18, iamt: 18000, csamt: 0 } }] }] }]);
    expect(j.b2cs).toContainEqual({ sply_ty: "INTER", pos: "29", typ: "OE", txval: 1000, rt: 5, iamt: 50, csamt: 0 });
    expect(j.exp).toEqual([{ exp_typ: "WOPAY", inv: [{ inum: "INV-26-0005", idt: "05-10-2026", val: 5000, itms: [{ txval: 5000, rt: 18, iamt: 0, csamt: 0 }] }] }]);
    expect(j.cdnr[0].nt[0]).toMatchObject({ ntty: "C", nt_num: "CN-26-0001", nt_dt: "05-10-2026", val: 118, pos: "32" });
    expect(j.nil.inv).toHaveLength(2);
    expect(Object.keys(j.hsn)).toEqual(["hsn_b2b", "hsn_b2c"]);
    expect(j.doc_issue.doc_det.map((d: { doc_num: number }) => d.doc_num)).toEqual([1, 5]);
    expect(j.doc_issue.doc_det[0].docs[0]).toEqual({ num: 1, from: "INV-26-0001", to: "INV-26-0007", totnum: 3, cancel: 1, net_issue: 2 });
    expect(j.cdnur).toBeUndefined();
  });
  it("sends a credit note on a B2C large invoice to CDNUR", () => {
    const g = buildGstr1([L({ docId: 9, kind: "credit", docNo: "CN-9", docValue: "11800", parentValue: "118000", party: "Ravi", partyState: "29", taxable: "10000", igst: "1800", rate: "18" })], [], { gstin: OURS });
    expect(g.cdnur).toMatchObject([{ typ: "B2CL", pos: "29", items: [{ txval: 10000, iamt: 1800 }] }]);
    expect(g.b2cs).toHaveLength(0);
  });
});

describe("GSTR-3B", () => {
  const out: OutLine[] = [
    L({ docId: 1, docNo: "A", taxable: "1000", cgst: "25", sgst: "25", rate: "5" }),
    L({ docId: 2, docNo: "B", partyState: "29", taxable: "500", igst: "90", rate: "18" }),
    L({ docId: 3, docNo: "C", gstType: "composition", gstin: KA, partyState: "29", taxable: "300", igst: "36", rate: "12" }),
    L({ docId: 4, docNo: "D", gstType: "export", taxable: "700", rate: "18" }),
    L({ docId: 5, docNo: "E", taxable: "80", rate: "0", category: "Exempt" }),
    L({ docId: 6, docNo: "F", taxable: "20", rate: "0", category: "Non-GST" }),
    L({ docId: 7, docNo: "G", kind: "credit", taxable: "100", cgst: "2.5", sgst: "2.5", rate: "5" }),
  ];
  const ins: InLine[] = [
    { kind: "purchase", gstType: "regular", partyState: "32", ownState: "32", taxable: "600", cgst: "15", sgst: "15", igst: "0", cess: "0", rate: "5", category: null },
    { kind: "purchase", gstType: "regular", partyState: "27", ownState: "32", taxable: "200", cgst: "0", sgst: "0", igst: "36", cess: "0", rate: "18", category: null },
    { kind: "debit", gstType: "regular", partyState: "32", ownState: "32", taxable: "100", cgst: "2.5", sgst: "2.5", igst: "0", cess: "0", rate: "5", category: null },
    { kind: "purchase", gstType: "composition", partyState: "32", ownState: "32", taxable: "250", cgst: "0", sgst: "0", igst: "0", cess: "0", rate: "0", category: null },
    { kind: "purchase", gstType: "regular", partyState: "33", ownState: "32", taxable: "40", cgst: "0", sgst: "0", igst: "0", cess: "0", rate: "0", category: "Exempt" },
  ];
  const b = buildGstr3b(out, ins, { tax: "18" });
  const row = (label: RegExp) => b.rows.find((x) => label.test(x.label))!;

  it("fills 3.1 and 3.2", () => {
    expect(row(/^Outward taxable supplies \(other/)).toMatchObject({ txval: 1700, iamt: 126, camt: 22.5, samt: 22.5 });
    expect(row(/\(zero rated/)).toMatchObject({ txval: 700, iamt: 0 });
    expect(row(/nil rated, exempted/)).toMatchObject({ txval: 80 });
    expect(row(/^Non-GST outward/)).toMatchObject({ txval: 20 });
    expect(b.states).toEqual([{ pos: "29", unregTxval: 500, unregIamt: 90, compTxval: 300, compIamt: 36 }]);
  });
  it("fills 4, 5 and the balance", () => {
    expect(b.rows.find((x) => x.code === "4(A)(5)")).toMatchObject({ iamt: 36, camt: 12.5, samt: 12.5 });
    expect(row(/ITC on expenses/).note).toMatch(/18\.00/);
    expect(row(/composition supplies — intra/)).toMatchObject({ txval: 250 });
    expect(row(/composition supplies — inter/)).toMatchObject({ txval: 40 });
    expect(row(/^Balance/)).toMatchObject({ iamt: 90, camt: 10, samt: 10 });
  });
});
