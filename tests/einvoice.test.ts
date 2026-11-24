import { describe, it, expect } from "vitest";
import Decimal from "decimal.js";
import { einvoiceBulkFile, einvoiceJson, einvoiceProblems, irpDate, parseIrpResult, type EinvDoc } from "../src/lib/gst/einvoice";
import { consignmentValue, ewbBulkFile, ewbByIrnJson, ewbJson, ewbProblems, ewbTime, ewbValidDays, ewbValidTill } from "../src/lib/gst/ewaybill";
import { validGstin } from "../src/lib/gst/states";

/** India GST e-invoice (INV-01 v1.1) and e-way bill files — docs/modules/tax-and-invoice-templates.md §India e-invoice. */
const KA = "29AAGCB7383J1Z4", MH = "27AAPFU0939F1ZV";
/** A second Karnataka GSTIN (valid check digit) for the intra-state buyer. */
const KA_BUYER = "29AAPFU0939F1ZR";
const seller = { gstin: KA, legalName: "Seller Pvt Ltd", addr1: "12 MG Road", place: "Bengaluru", pin: "560001", state: "29" };

/** NIC's example A: B2B within Karnataka, 10 × 100 at 18%. */
const intra = (): EinvDoc => ({
  type: "INV", supplyType: "B2B", no: "inv/25-26/0001", date: "2026-11-20", seller,
  buyer: { gstin: KA_BUYER, legalName: "Buyer Traders", addr1: "5 Church St", place: "Bengaluru", pin: "560034", state: "29", pos: "29" },
  items: [{ name: "Widget", isService: false, hsn: "847130", qty: 10, unit: "NOS", unitPrice: 100, gross: 1000, discount: 0, taxable: 1000, rate: 18, igst: 0, cgst: 90, sgst: 90, cess: 0 }],
  total: 1180,
});
/** NIC's example B: Karnataka → Maharashtra, a laptop line with a discount and a service line, IGST. */
const inter = (): EinvDoc => ({
  type: "INV", supplyType: "B2B", no: "INV/25-26/0002", date: "2026-11-20", seller,
  buyer: { gstin: MH, legalName: "Mumbai Buyer LLP", addr1: "1 Nariman Point", place: "Mumbai", pin: "400021", state: "27", pos: "27" },
  items: [
    { name: "Laptop", isService: false, hsn: "847130", qty: 2, unit: "NOS", unitPrice: 25000, gross: 50000, discount: 500, taxable: 49500, rate: 18, igst: 8910, cgst: 0, sgst: 0, cess: 0 },
    { name: "Setup service", isService: true, hsn: "998313", qty: 1, unit: "OTH", unitPrice: 5000, gross: 5000, discount: 0, taxable: 5000, rate: 18, igst: 900, cgst: 0, sgst: 0, cess: 0 },
  ],
  total: 64310,
});

describe("India e-invoice JSON", () => {
  it("the test GSTINs are valid", () => { expect(validGstin(KA)).toBe(true); expect(validGstin(MH)).toBe(true); });

  it("builds NIC's inter-state example field for field", () => {
    const j = einvoiceJson(inter());
    expect(j.Version).toBe("1.1");
    expect(j.TranDtls).toEqual({ TaxSch: "GST", SupTyp: "B2B", RegRev: "N", IgstOnIntra: "N" });
    expect(j.DocDtls).toEqual({ Typ: "INV", No: "INV/25-26/0002", Dt: "20/11/2026" });
    expect(j.SellerDtls).toMatchObject({ Gstin: KA, Pin: 560001, Stcd: "29", Loc: "Bengaluru" });
    expect(j.BuyerDtls).toMatchObject({ Gstin: MH, Pos: "27", Stcd: "27", Pin: 400021 });
    expect(j.ItemList[0]).toMatchObject({ SlNo: "1", IsServc: "N", HsnCd: "847130", Qty: 2, Unit: "NOS", UnitPrice: 25000, TotAmt: 50000, Discount: 500, AssAmt: 49500, GstRt: 18, IgstAmt: 8910, CgstAmt: 0, SgstAmt: 0, TotItemVal: 58410 });
    expect(j.ItemList[1]).toMatchObject({ SlNo: "2", IsServc: "Y", HsnCd: "998313", AssAmt: 5000, IgstAmt: 900, TotItemVal: 5900 });
    expect("Unit" in j.ItemList[1]!).toBe(false); // services: no unit
    expect(j.ValDtls).toMatchObject({ AssVal: 54500, CgstVal: 0, SgstVal: 0, IgstVal: 9810, TotInvVal: 64310 });
    expect(einvoiceProblems(inter())).toEqual([]);
  });

  it("upper-cases the number, pads state codes, keeps AssAmt = TotAmt − Discount after rounding", () => {
    const d = intra();
    d.seller = { ...seller, state: "7" as string }; d.buyer = { ...d.buyer, state: "7", pos: "7" };
    d.items[0] = { ...d.items[0]!, gross: new Decimal("333.335"), taxable: new Decimal("300.004"), discount: new Decimal("33.331") };
    const j = einvoiceJson(d);
    expect(j.DocDtls.No).toBe("INV/25-26/0001");
    expect(j.SellerDtls.Stcd).toBe("07"); expect(j.BuyerDtls.Pos).toBe("07");
    const it0 = j.ItemList[0]!;
    expect(new Decimal(it0.TotAmt).minus(it0.Discount).toNumber()).toBe(it0.AssAmt);
  });

  it("credit notes carry the invoice they correct", () => {
    const j = einvoiceJson({ ...intra(), type: "CRN", no: "CN/25-26/0001", preceding: { no: "inv/25-26/0001", date: "2026-11-20" } });
    expect(j.DocDtls.Typ).toBe("CRN");
    expect(j.RefDtls).toEqual({ PrecDocDtls: [{ InvNo: "INV/25-26/0001", InvDt: "20/11/2026" }] });
  });

  it("asks for the e-way bill with the IRN when transport is given", () => {
    const j = einvoiceJson({ ...inter(), ewb: { mode: "1", distance: 840.4, vehicleNo: "ka 01 ab 1234", transporterId: null } });
    expect(j.EwbDtls).toEqual({ Distance: 840, TransMode: "1", VehNo: "KA01AB1234", VehType: "R" });
  });

  it("finds what the IRP would refuse", () => {
    const wrongTax = inter(); wrongTax.items[0] = { ...wrongTax.items[0]!, igst: 0, cgst: 4455, sgst: 4455 };
    expect(einvoiceProblems(wrongTax).join(" ")).toMatch(/should be IGST/);
    const igstIntra = intra(); igstIntra.items[0] = { ...igstIntra.items[0]!, igst: 180, cgst: 0, sgst: 0 };
    expect(einvoiceProblems(igstIntra).join(" ")).toMatch(/should be CGST \+ SGST/);
    expect(einvoiceProblems({ ...intra(), no: "0001" }).join(" ")).toMatch(/doesn't fit/);
    expect(einvoiceProblems({ ...intra(), b2c: true })).toHaveLength(1);
    const noHsn = intra(); noHsn.items[0] = { ...noHsn.items[0]!, hsn: "84" };
    expect(einvoiceProblems(noHsn).join(" ")).toMatch(/HSN/);
    expect(einvoiceProblems({ ...intra(), total: 1190 }).join(" ")).toMatch(/doesn't match/);
    expect(einvoiceProblems({ ...intra(), total: 1180.9 })).toEqual([]); // within ±1
    expect(einvoiceProblems(intra(), { today: "2026-12-25", maxAgeDays: 30 }).join(" ")).toMatch(/35 days old/);
    expect(einvoiceProblems(intra(), { today: "2026-12-25", maxAgeDays: null })).toEqual([]);
  });

  it("bulk upload is a plain array; the IRP's answer is read back", () => {
    const f = JSON.parse(einvoiceBulkFile([einvoiceJson(intra()), einvoiceJson(inter())]));
    expect(Array.isArray(f)).toBe(true); expect(f).toHaveLength(2); expect(f[0].Version).toBe("1.1");
    const irn = "a".repeat(32) + "0123456789abcdef0123456789ABCDEF";
    expect(parseIrpResult({ irn, ackNo: "112010036563310", ackDate: "24/11/2026 14:05" })).toEqual({ irn: irn.toLowerCase(), ackNo: "112010036563310", ackDate: "2026-11-24T08:35:00.000Z" });
    expect(parseIrpResult({ irn, ackNo: "112010036563310", ackDate: "2026-11-24 14:05:00" })).toMatchObject({ ackDate: "2026-11-24T08:35:00.000Z" });
    expect(parseIrpResult({ irn: "abc", ackNo: "1", ackDate: "" })).toMatch(/64/);
    expect(parseIrpResult({ irn, ackNo: "12", ackDate: "x" })).toMatch(/Ack no/);
    expect(parseIrpResult({ irn, ackNo: "112010036563310", ackDate: "soon" })).toMatch(/Ack date/);
    expect(irpDate("2027-01-05")).toBe("05/01/2027");
  });
});

describe("India e-way bill", () => {
  const withRoad = (d: EinvDoc): EinvDoc => ({ ...d, ewb: { mode: "1", distance: 840, vehicleNo: "KA01AB1234" } });

  it("GENEWAYBILL: inter-state goes as IGST rates, intra-state as CGST + SGST halves", () => {
    const j = ewbJson(withRoad(inter()));
    expect(j).toMatchObject({ supplyType: "O", subSupplyType: "1", docType: "INV", docNo: "INV/25-26/0002", docDate: "20/11/2026", fromGstin: KA, fromPincode: 560001, fromStateCode: 29, toGstin: MH, toPincode: 400021, toStateCode: 27, transactionType: 1 });
    expect(j).toMatchObject({ totalValue: 54500, igstValue: 9810, cgstValue: 0, totInvValue: 64310, otherValue: 0, transMode: "1", transDistance: "840", vehicleNo: "KA01AB1234", vehicleType: "R" });
    expect(j.itemList[0]).toMatchObject({ hsnCode: 847130, igstRate: 18, cgstRate: 0, taxableAmount: 49500, qtyUnit: "NOS" });
    const k = ewbJson(withRoad(intra()));
    expect(k.itemList[0]).toMatchObject({ igstRate: 0, cgstRate: 9, sgstRate: 9 });
  });

  it("exports go to state 99 and the port's PIN", () => {
    const d = withRoad(inter());
    const j = ewbJson({ ...d, supplyType: "EXPWOP", buyer: { ...d.buyer, gstin: "URP", state: "96", pos: "96", pin: "999999" }, ewb: { ...d.ewb!, exportPortPin: "400001" } });
    expect(j).toMatchObject({ subSupplyType: "3", toGstin: "URP", toStateCode: 99, actToStateCode: 99, toPincode: 400001 });
  });

  it("the bulk file renames fields as the portal's tool does", () => {
    const f = ewbBulkFile(KA, [ewbJson(withRoad(inter()))]);
    expect(f.version).toBe("1.1.1026");
    const b = f.billLists[0]!;
    expect(b).toMatchObject({ userGstin: KA, transType: 1, actualFromStateCode: 29, actualToStateCode: 27, OthValue: 0, TotNonAdvolVal: 0, mainHsnCode: "847130", transMode: 1, transDistance: 840, subSupplyType: 1 });
    expect("transactionType" in b).toBe(false);
    expect(b.itemList[0]).toMatchObject({ itemNo: 1, hsnCode: "847130" });
  });

  it("EWB by IRN payload", () => {
    expect(ewbByIrnJson("f".repeat(64), { mode: "1", distance: 12, vehicleNo: "KL07AB1234", transporterId: MH, transporterName: "Fast Movers" }))
      .toEqual({ Irn: "f".repeat(64), Distance: 12, TransId: MH, TransName: "Fast Movers", TransMode: "1", VehNo: "KL07AB1234", VehType: "R" });
  });

  it("the limit counts tax and leaves out exempt lines; validity is a day per 200 km to midnight", () => {
    const d = intra(); d.items.push({ name: "Rice (exempt)", isService: false, hsn: "1006", qty: 1, unit: "KGS", unitPrice: 60000, gross: 60000, discount: 0, taxable: 60000, rate: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 });
    expect(consignmentValue(d).toNumber()).toBe(1180);
    expect(consignmentValue({ ...d, supplyType: "EXPWOP" }).toNumber()).toBe(61180);
    expect([ewbValidDays(0), ewbValidDays(200), ewbValidDays(201), ewbValidDays(840), ewbValidDays(40, true)]).toEqual([1, 1, 2, 5, 2]);
    // made 24 Nov 10:30 IST for 250 km → 2 days → ends 26 Nov 23:59 IST
    expect(ewbValidTill("2026-11-24T05:00:00.000Z", 250)).toBe("2026-11-26T18:29:00.000Z");
  });

  it("problems and the portal's two date formats", () => {
    expect(ewbProblems(withRoad(inter()), "2026-11-24")).toEqual([]);
    expect(ewbProblems({ ...inter(), ewb: null }, "2026-11-24").join(" ")).toMatch(/transport/);
    expect(ewbProblems({ ...withRoad(inter()), type: "CRN" }, "2026-11-24").join(" ")).toMatch(/not a credit/);
    expect(ewbProblems(withRoad(inter()), "2027-06-01").join(" ")).toMatch(/180 days/);
    expect(ewbProblems({ ...inter(), ewb: { mode: "1", distance: 10, vehicleNo: "12345" } }, "2026-11-24").join(" ")).toMatch(/KL07AB1234/);
    expect(ewbTime("25/09/2018 10:30:00 PM")).toBe("2018-09-25T17:00:00.000Z");
    expect(ewbTime("2020-04-24 11:28:00")).toBe("2020-04-24T05:58:00.000Z");
    expect(ewbTime("nonsense")).toBeNull();
  });
});
