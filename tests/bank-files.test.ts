import { describe, it, expect } from "vitest";
import { buildBankFile, missingFor, bankFormatFor, type BankRow } from "../src/lib/bank-files";

/** docs/32 H4 — bank / WPS salary files: each format's layout, and people missing details left out. */
const row = (o: Partial<BankRow> = {}): BankRow => ({
  userId: 1, name: "Fatima A", code: "E01", bankName: "Bank", accountNo: "123456789", iban: "AE07 0331 2345 6789 0123 456", ifsc: null, routing: "803320101",
  labourNo: "12345678901234", idNo: "2123456789", periodFrom: "2026-11-01", periodTo: "2026-11-30", days: 30, leaveDays: 2,
  basic: "3500.00", housing: "750.00", otherEarnings: "0.00", variable: "200.00", deductions: "300.00", net: "4150.00", ...o,
});
const now = new Date(Date.UTC(2026, 11, 1, 9, 30, 5));
const o = { runNo: "PR-26-011", periodFrom: "2026-11-01", periodTo: "2026-11-30", now, currency: "AED", label: "Nov 2026" };

describe("bank files", () => {
  it("picks the format from the country", () => {
    expect([bankFormatFor("AE"), bankFormatFor("SA"), bankFormatFor("IN"), bankFormatFor("GB")]).toEqual(["ae_sif", "sa_csv", "in_neft", "csv"]);
  });

  it("writes a UAE SIF: EDR per person, SCR total, file name from employer id and time", () => {
    const r = buildBankFile("ae_sif", [row(), row({ userId: 2, name: "Ravi", labourNo: "98765432109876", iban: "AE460090004000000123456", routing: "800110101", net: "3000.00", variable: "0.00", leaveDays: 0 })],
      { employerId: "0000012345678", routingCode: "803320101", labourPaperTypeId: 5 }, o);
    if ("error" in r) throw new Error(r.error);
    expect(r.filename).toBe("0000012345678261201093005.SIF");
    expect(r.body.split("\r\n")).toEqual([
      "EDR,12345678901234,803320101,AE070331234567890123456,2026-11-01,2026-11-30,30,3950.00,200.00,2",
      "EDR,98765432109876,800110101,AE460090004000000123456,2026-11-01,2026-11-30,30,3000.00,0.00,0",
      "SCR,0000012345678,803320101,2026-12-01,0930,112026,2,7150.00,AED,PR-26-011",
      "",
    ]);
    expect([r.included, r.total]).toEqual([2, "7150.00"]);
  });

  it("leaves out people missing a detail and says why", () => {
    const st = { employerId: "0000012345678", routingCode: "803320101", labourPaperTypeId: 5 };
    expect(missingFor("ae_sif", row({ labourNo: null }), st)).toMatch(/labour card/);
    expect(missingFor("ae_sif", row({ routing: "12" }), st)).toMatch(/routing/);
    expect(missingFor("ae_sif", row({ iban: "SA0380000000608010167519" }), st)).toMatch(/UAE IBAN/);
    expect(missingFor("ae_sif", row({ labourNo: null }), {})).toMatch(/pick the paper/);
    expect(missingFor("sa_csv", row({ iban: "SA03 8000 0000 6080 1016 7519" }), { idPaperTypeId: 3 })).toBeNull();
    expect(missingFor("sa_csv", row({ iban: "SA0380000000608010167519", idNo: null }), { idPaperTypeId: 3 })).toMatch(/Iqama/);
    expect(missingFor("in_neft", row({ ifsc: "HDFC0001234" }), {})).toBeNull();
    expect(missingFor("in_neft", row({ ifsc: "HDFC1234" }), {})).toMatch(/IFSC/);
    expect(missingFor("csv", row({ net: "0" }), {})).toBe("nothing to pay");
    const r = buildBankFile("ae_sif", [row(), row({ userId: 2, name: "Ali", routing: null })], st, o);
    if ("error" in r) throw new Error(r.error);
    expect(r.included).toBe(1);
    expect(r.missing).toEqual([{ userId: 2, name: "Ali", why: "no 9-digit bank routing code on their HR profile" }]);
  });

  it("refuses a SIF without the employer's numbers", () => {
    expect(buildBankFile("ae_sif", [row()], { routingCode: "803320101" }, o)).toEqual({ error: "Enter the employer's 13-digit MOL establishment number" });
    expect(buildBankFile("csv", [row({ net: "0" })], {}, o)).toEqual({ error: "No one in this run has the details this format needs — see the list" });
  });

  it("writes the Saudi, India and plain CSVs, quoting where needed", () => {
    const sa = buildBankFile("sa_csv", [row({ iban: "SA0380000000608010167519", name: "Khan, Imran" })], { idPaperTypeId: 3 }, { ...o, currency: "SAR" });
    if ("error" in sa) throw new Error(sa.error);
    expect(sa.body.split("\r\n")[1]).toBe('"Khan, Imran",E01,2123456789,SA0380000000608010167519,Bank,3500.00,750.00,200.00,300.00,4150.00,2026-11-01 to 2026-11-30');
    const ind = buildBankFile("in_neft", [row({ ifsc: "hdfc0001234", net: "25000" })], {}, { ...o, currency: "INR" });
    if ("error" in ind) throw new Error(ind.error);
    expect(ind.filename).toBe("neft-PR-26-011.csv");
    expect(ind.body.split("\r\n")[1]).toBe("Fatima A,123456789,HDFC0001234,25000.00,Salary Nov 2026,E01");
    const pl = buildBankFile("csv", [row()], {}, o);
    if ("error" in pl) throw new Error(pl.error);
    expect(pl.body.split("\r\n")[0]).toMatch(/^Name,Code,Bank,Account number,IBAN/);
  });
});
