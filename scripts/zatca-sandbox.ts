/**
 * ZATCA developer-sandbox check (docs/modules/tax-and-invoice-templates.md §ZATCA Phase 2): runs the app's own CSR,
 * signing and Fatoora API code end to end against https://gw-fatoora.zatca.gov.sa/e-invoicing/developer-portal with
 * the sandbox OTP — onboarding, the six compliance samples, bills shaped like real ones (several lines, bill discount,
 * exempt / zero-rated with VATEX, Arabic names, a credit note, an export), production CSID, then one reported and one
 * cleared bill. Then a second branch (Jeddah) is set up as its own unit — own key, address and chain from ICV 1, as
 * each shop is in the app (services/zatca.ts, per shop) — and reports one bill. Test data only. Exit code 1 if ZATCA rejects anything.
 *   pnpm zatca:sandbox [out-dir]     (the signed XML and ZATCA's answers are written to out-dir, default a temp dir)
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCsr, newPrivateKey, readCertificate, spki } from "@/lib/zatca/csr";
import { complianceCsid, complianceCheck, productionCsid, renewProductionCsid, reportInvoice, clearInvoice, SANDBOX_OTP, SANDBOX_VAT, type FatooraResult } from "@/lib/zatca/api";
import { signInvoice } from "@/lib/zatca/sign";
import { FIRST_PIH, type ZatcaInvoice, type ZatcaLine } from "@/lib/zatca/ubl";
import { complianceSamples, lineCategory } from "@/lib/services/zatca";
import { fitBill } from "@/lib/zatca/fit";
import { b64 } from "@/lib/zatca/der";
import { secp256k1 } from "@noble/curves/secp256k1.js";

const OUT = process.argv[2] ?? mkdtempSync(join(tmpdir(), "zatca-sandbox-"));
const VAT = SANDBOX_VAT; // ZATCA's sample VAT number — the only one the developer portal accepts
const seller = { name: "Test Mobiles Co", vatNumber: VAT, crn: "1010010000", address: { street: "King Fahd Road", building: "1234", district: "Al Olaya", city: "Riyadh", postalZone: "12345" } };
const abroad = { street: "Sheikh Zayed Rd", building: "0000", district: "Trade Centre", city: "Dubai", postalZone: "00000", country: "AE" };
let failed = 0;
const answers: unknown[] = [];

function show(id: string, r: FatooraResult) {
  const v = (r.raw as { validationResults?: { status?: string } }).validationResults?.status;
  const bad = !r.ok || r.errors.length > 0;
  if (bad) failed++;
  console.log(`${bad ? "✗" : r.warnings.length ? "!" : "✓"} ${id}: http ${r.http} ${r.status}${v ? ` / ${v}` : ""}`);
  for (const m of [...r.errors, ...r.warnings]) console.log(`    ${m}`);
  answers.push({ id, raw: r.raw });
}

async function main() {
  const key = newPrivateKey();
  const csr = buildCsr(key, { commonName: "TST-886431145-399999999900003", serialNumber: "1-TST|2-TST|3-ed22f1d8-e6a2-1118-9b58-d9a8f11e445f", orgUnit: "Riyadh Branch", org: seller.name, vatNumber: VAT, invoiceTypes: "1100", address: "King Fahd Road 1234, Riyadh", industry: "Retail" }, "sandbox");
  const comp = await complianceCsid("sandbox", csr.forApi, SANDBOX_OTP);
  if ("error" in comp) { console.log(`✗ compliance CSID: ${comp.error}`); process.exitCode = 1; return; }
  const cert = readCertificate(comp.token);
  const sameKey = b64(cert.publicKey) === b64(spki(secp256k1.getPublicKey(key, false)));
  console.log(`✓ compliance CSID (certificate ${cert.issuer}, our key: ${sameKey})`);
  if (!sameKey) failed++;

  const riyadh = new Date(Date.now() + 3 * 3600_000).toISOString();
  const base = { issueDate: riyadh.slice(0, 10), issueTime: riyadh.slice(11, 19), currency: "SAR", seller, paymentCode: "10" };
  const k = 0.93; // a 7 % bill discount spread over the line prices, as zatcaInvoiceOf does
  const ex = lineCategory({ unitTax: 0, categoryName: "Exempt VATEX-SA-29", buyerAbroad: false });
  const rich: ZatcaLine[] = [
    { name: "شاحن سريع 20 واط", quantity: "3", unitCode: "PCE", price: (86.9565 * k).toFixed(4), cat: "S", rate: "15" },
    { name: "Screen guard & case <combo>", quantity: "1.5", unitCode: "KGM", price: (33.3333 * k).toFixed(4), cat: "S", rate: "15" },
    { name: "Financial service fee", quantity: "1", unitCode: "PCE", price: (50 * k).toFixed(4), cat: ex.cat, rate: 0, exemptionCode: ex.code, exemptionReason: ex.reason },
    { name: "Medicine", quantity: "2", unitCode: "PCE", price: (12.5 * k).toFixed(4), cat: "Z", rate: 0, exemptionCode: "VATEX-SA-35", exemptionReason: "Medicines and medical equipment" },
  ];
  const plain = { reason: null, billingRef: null, deliveryDate: null, buyer: null };
  // a bill fitted as zatcaInvoiceOf does (zatca/fit.ts): VAT-inclusive prices, a bill discount, shipping and a packing
  // charge carrying the VAT of the main supply, an exempt line, round-off to a whole riyal → PayableRoundingAmount;
  // and a 10.00 bill that has no exact taxable value at 15 % (one halala of payable rounding)
  const fitInc = [{ inc: (10 * 3 * k).toFixed(4), cat: "S" as const, rate: 15 }, { inc: (23 * 1.5 * k).toFixed(4), cat: "S" as const, rate: 15 }, { inc: (50 * k).toFixed(4), cat: ex.cat, rate: 0, code: ex.code, reason: ex.reason }];
  const fitted = fitBill(fitInc, [{ reason: "Shipping", reasonCode: "SAA", inc: "25" }, { reason: "Gift packing", inc: "4.5" }]);
  const fittedLines: ZatcaLine[] = [
    { name: "Cable", quantity: "3", unitCode: "PCE", price: 0, net: fitted.nets[0], cat: "S", rate: "15" },
    { name: "Glass", quantity: "1.5", unitCode: "PCE", price: 0, net: fitted.nets[1], cat: "S", rate: "15" },
    { name: "Financial service fee", quantity: "1", unitCode: "PCE", price: 0, net: fitted.nets[2], cat: ex.cat, rate: 0, exemptionCode: ex.code, exemptionReason: ex.reason },
  ];
  const fittedPayable = fitInc.reduce((a, x) => a + Number(x.inc), 0) + 25 + 4.5;
  const ten = fitBill([{ inc: "10.0000", cat: "S", rate: 15 }], []);
  const advSmp = crypto.randomUUID(), advStd = crypto.randomUUID();
  const stdBuyer = { name: "شركة الاختبار التجارية", vatNumber: "300000000000003", address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Jeddah", postalZone: "23333" } };
  const extra: Array<Omit<ZatcaInvoice, "icv" | "pih">> = [
    { ...base, ...plain, kind: "simplified", type: "invoice", id: "SMP-RICH-1", uuid: crypto.randomUUID(), lines: rich },
    { ...base, ...plain, kind: "standard", type: "invoice", id: "STD-RICH-1", uuid: crypto.randomUUID(), deliveryDate: base.issueDate, lines: rich,
      buyer: { name: "شركة الاختبار التجارية", vatNumber: "300000000000003", address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Jeddah", postalZone: "23333" } } },
    { ...base, ...plain, kind: "simplified", type: "credit", id: "SMP-RICH-CN-1", uuid: crypto.randomUUID(), reason: "Customer returned one charger", billingRef: { id: "SMP-RICH-1", issueDate: base.issueDate }, lines: [{ ...rich[0]!, quantity: "1" }] },
    // docs/36 Phase B: price only (quantity 1 at the change, no goods back) and a debit note, simplified and standard
    { ...base, ...plain, kind: "simplified", type: "credit", id: "SMP-PRICE-CN-1", uuid: crypto.randomUUID(), reason: "Damaged, customer kept it", billingRef: { id: "SMP-RICH-1", issueDate: base.issueDate },
      lines: [{ name: "Charger — price reduction", quantity: 1, unitCode: "PCE", price: 20, cat: "S", rate: 15 }] },
    { ...base, ...plain, kind: "simplified", type: "debit", id: "SMP-DBN-1", uuid: crypto.randomUUID(), reason: "Extra charge", billingRef: { id: "SMP-RICH-1", issueDate: base.issueDate },
      lines: [{ name: "Delivery to Jeddah", quantity: 1, unitCode: "PCE", price: 50, cat: "S", rate: 15 }] },
    { ...base, ...plain, kind: "standard", type: "credit", id: "STD-PRICE-CN-1", uuid: crypto.randomUUID(), deliveryDate: base.issueDate, reason: "Price agreed lower", billingRef: { id: "STD-RICH-1", issueDate: base.issueDate },
      buyer: { name: "شركة الاختبار التجارية", vatNumber: "300000000000003", address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Jeddah", postalZone: "23333" } },
      lines: [{ name: "Charger — price reduction", quantity: 1, unitCode: "PCE", price: 20, cat: "S", rate: 15 }] },
    { ...base, ...plain, kind: "standard", type: "debit", id: "STD-DBN-1", uuid: crypto.randomUUID(), deliveryDate: base.issueDate, reason: "Price agreed higher", billingRef: { id: "STD-RICH-1", issueDate: base.issueDate },
      buyer: { name: "شركة الاختبار التجارية", vatNumber: "300000000000003", address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Jeddah", postalZone: "23333" } },
      lines: [{ name: "Charger — price correction", quantity: 1, unitCode: "PCE", price: 10, cat: "S", rate: 15 }] },
    // docs/36 Phase B2: an advance tax invoice (386) and the final bills that deduct it (whole and in part)
    { ...base, ...plain, kind: "simplified", type: "advance", id: "SMP-ADV-1", uuid: advSmp, lines: [{ name: "Advance payment — phone order", quantity: 1, unitCode: "PCE", price: 1000, cat: "S", rate: 15 }] },
    { ...base, ...plain, kind: "simplified", type: "invoice", id: "SMP-AFTER-ADV-1", uuid: crypto.randomUUID(), lines: [{ name: "Phone", quantity: 1, unitCode: "PCE", price: 4000, cat: "S", rate: 15 }],
      prepaid: [{ id: "SMP-ADV-1", uuid: advSmp, issueDate: base.issueDate, issueTime: base.issueTime, taxable: 1000, tax: 150, cat: "S", rate: 15 }] },
    { ...base, ...plain, kind: "standard", type: "advance", id: "STD-ADV-1", uuid: advStd, deliveryDate: base.issueDate, buyer: stdBuyer, lines: [{ name: "Advance payment — fit-out", quantity: 1, unitCode: "PCE", price: 2000, cat: "S", rate: 15 }] },
    { ...base, ...plain, kind: "standard", type: "invoice", id: "STD-AFTER-ADV-1", uuid: crypto.randomUUID(), deliveryDate: base.issueDate, buyer: stdBuyer,
      lines: [{ name: "Shop fit-out", quantity: 1, unitCode: "PCE", price: 1500, cat: "S", rate: 15 }, { name: "Training (exempt)", quantity: 1, unitCode: "PCE", price: 100, cat: ex.cat, rate: 0, exemptionCode: ex.code, exemptionReason: ex.reason }],
      prepaid: [{ id: "STD-ADV-1", uuid: advStd, issueDate: base.issueDate, issueTime: base.issueTime, taxable: 1200, tax: 180, cat: "S", rate: 15 }] },
    { ...base, ...plain, kind: "standard", type: "credit", id: "STD-ADV-CN-1", uuid: crypto.randomUUID(), deliveryDate: base.issueDate, reason: "Advance not used — given back", billingRef: { id: "STD-ADV-1", issueDate: base.issueDate }, buyer: stdBuyer,
      lines: [{ name: "Advance payment — fit-out (unused part)", quantity: 1, unitCode: "PCE", price: 800, cat: "S", rate: 15 }] },
    // docs/36 C4: an export is a standard invoice with the export flag (InvoiceTypeCode name 0100100), no buyer VAT number
    { ...base, ...plain, kind: "standard", type: "invoice", id: "STD-EXPORT-1", uuid: crypto.randomUUID(), export: true, deliveryDate: base.issueDate, paymentCode: "42", buyer: { name: "Dubai Buyer LLC", vatNumber: null, otherId: { scheme: "OTH", value: "DXB-LIC-778812" }, address: abroad },
      lines: [{ name: "Phone", quantity: 1, unitCode: "PCE", price: 1000, cat: "Z", rate: 0, exemptionCode: "VATEX-SA-32", exemptionReason: "Export of goods" }] },
    // docs/36 C3 + C2 + C7: a business buyer with a CR number and no VAT number → standard, full national address with the additional number, paid by card
    { ...base, ...plain, kind: "standard", type: "invoice", id: "STD-CRN-1", uuid: crypto.randomUUID(), deliveryDate: base.issueDate, paymentCode: "48",
      buyer: { name: "Al-Noor Trading", vatNumber: null, otherId: { scheme: "CRN", value: "1010101010" }, address: { street: "Prince Sultan", building: "2322", plot: "8228", district: "Al-Murabba", city: "Riyadh", postalZone: "23333" } },
      lines: [{ name: "Charger", quantity: 2, unitCode: "PCE", price: 100, cat: "S", rate: 15 }] },
    // docs/36 C7: on credit (30), simplified
    { ...base, ...plain, kind: "simplified", type: "invoice", id: "SMP-CREDIT-PAY-1", uuid: crypto.randomUUID(), paymentCode: "30", lines: [{ name: "Cable", quantity: 1, unitCode: "PCE", price: 40, cat: "S", rate: 15 }] },
    // docs/36 C6: a bill in USD — the SAR TaxTotal at 3.75
    { ...base, ...plain, kind: "simplified", type: "invoice", id: "SMP-USD-1", uuid: crypto.randomUUID(), currency: "USD", sarRate: "3.75", lines: [{ name: "Headphones", quantity: 1, unitCode: "PCE", price: 80, cat: "S", rate: 15 }] },
    { ...base, ...plain, kind: "simplified", type: "invoice", id: "SMP-FIT-1", uuid: crypto.randomUUID(), lines: fittedLines, charges: fitted.charges, payable: Math.round(fittedPayable).toFixed(2) },
    { ...base, ...plain, kind: "standard", type: "invoice", id: "STD-FIT-1", uuid: crypto.randomUUID(), deliveryDate: base.issueDate, lines: fittedLines, charges: fitted.charges, payable: Math.round(fittedPayable).toFixed(2),
      buyer: { name: "Fit Test Trading", vatNumber: "300000000000003", address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Jeddah", postalZone: "23333" } } },
    { ...base, ...plain, kind: "simplified", type: "invoice", id: "SMP-TEN-1", uuid: crypto.randomUUID(), payable: "10.00",
      lines: [{ name: "Ten riyal item", quantity: 1, unitCode: "PCE", price: 0, net: ten.nets[0], cat: "S", rate: 15 }] },
  ];
  let pih = FIRST_PIH, icv = 0;
  const sign = (inv: Omit<ZatcaInvoice, "icv" | "pih">, certificate: string, k = key) => {
    const full = { ...inv, icv: ++icv, pih } as ZatcaInvoice;
    const s = signInvoice(full, k, certificate, new Date());
    writeFileSync(join(OUT, `${full.id}.xml`), s.xml);
    pih = s.hash;
    return { inv: full, ...s };
  };
  for (const inv of [...complianceSamples(base, "1100"), ...extra]) {
    const s = sign(inv, cert.base64);
    show(inv.id, await complianceCheck("sandbox", comp, s.xml, s.hash, inv.uuid));
  }

  const prod = await productionCsid("sandbox", comp);
  if ("error" in prod) { console.log(`✗ production CSID: ${prod.error}`); process.exitCode = 1; return; }
  const pcert = readCertificate(prod.token);
  console.log(`✓ production CSID (certificate ${pcert.issuer})`);
  for (const kind of ["simplified", "standard"] as const) {
    const s = sign({ ...complianceSamples(base, kind === "standard" ? "1000" : "0100")[0]!, id: `${kind === "standard" ? "STD" : "SMP"}-LIVE-1`, uuid: crypto.randomUUID() }, pcert.base64);
    const r = kind === "standard" ? await clearInvoice("sandbox", prod, s.xml, s.hash, s.inv.uuid) : await reportInvoice("sandbox", prod, s.xml, s.hash, s.inv.uuid);
    show(`${s.inv.id} (${kind === "standard" ? "clearance" : "reporting"})`, r);
  }
  // docs/36 L1: renew the production certificate with a new key (PATCH /production/csids + OTP); the same device's chain goes on
  const key3 = newPrivateKey();
  const csr3 = buildCsr(key3, { commonName: "TST-886431145-399999999900003", serialNumber: "1-TST|2-TST|3-ed22f1d8-e6a2-1118-9b58-d9a8f11e445f", orgUnit: "Riyadh Branch", org: seller.name, vatNumber: VAT, invoiceTypes: "1100", address: "King Fahd Road 1234, Riyadh", industry: "Retail" }, "sandbox");
  const ren = await renewProductionCsid("sandbox", prod, csr3.forApi, SANDBOX_OTP);
  if ("error" in ren) { console.log(`✗ renew production CSID: ${ren.error}`); failed++; }
  else {
    const rc = readCertificate(ren.token);
    console.log(`✓ renewed production CSID (certificate ${rc.issuer}, new token: ${ren.token !== prod.token})`);
    const s = sign({ ...complianceSamples(base, "0100")[0]!, id: "SMP-RENEWED-1", uuid: crypto.randomUUID() }, rc.base64, key3);
    show(`${s.inv.id} (reporting with the renewed certificate, counter ${s.inv.icv})`, await reportInvoice("sandbox", ren, s.xml, s.hash, s.inv.uuid));
  }
  await secondBranch(riyadh);
}

/** A second shop as its own EGS unit: its own key and CSR with its own address, the B2C samples, then one reported bill whose chain starts at ICV 1. */
async function secondBranch(at: string) {
  const jeddah = { ...seller, address: { street: "Tahlia St", building: "5678", district: "Al Andalus", city: "Jeddah", postalZone: "23326" } };
  const key2 = newPrivateKey();
  const csr2 = buildCsr(key2, { commonName: "TST-886431145-399999999900003-J", serialNumber: "1-TST|2-TST|3-jeddah-branch", orgUnit: "Jeddah Branch", org: seller.name, vatNumber: VAT, invoiceTypes: "0100", address: "Tahlia St 5678, Al Andalus, Jeddah 23326", industry: "Retail" }, "sandbox");
  const comp2 = await complianceCsid("sandbox", csr2.forApi, SANDBOX_OTP);
  if ("error" in comp2) { console.log(`✗ Jeddah compliance CSID: ${comp2.error}`); failed++; return; }
  const cert2 = readCertificate(comp2.token);
  console.log("✓ Jeddah branch: compliance CSID");
  const base2 = { issueDate: at.slice(0, 10), issueTime: at.slice(11, 19), currency: "SAR", seller: jeddah, paymentCode: "10" };
  let pih2 = FIRST_PIH, icv2 = 0;
  const sign2 = (inv: Omit<ZatcaInvoice, "icv" | "pih">, certificate: string) => {
    const full = { ...inv, icv: ++icv2, pih: pih2 } as ZatcaInvoice;
    const s = signInvoice(full, key2, certificate, new Date());
    writeFileSync(join(OUT, `JEDDAH-${full.id}.xml`), s.xml);
    pih2 = s.hash;
    return { inv: full, ...s };
  };
  for (const inv of complianceSamples(base2, "0100")) {
    const s = sign2(inv, cert2.base64);
    show(`Jeddah ${inv.id}`, await complianceCheck("sandbox", comp2, s.xml, s.hash, inv.uuid));
  }
  const prod2 = await productionCsid("sandbox", comp2);
  if ("error" in prod2) { console.log(`✗ Jeddah production CSID: ${prod2.error}`); failed++; return; }
  console.log("✓ Jeddah branch: production CSID");
  icv2 = 0; pih2 = FIRST_PIH; // the live chain starts afresh, as a new unit's does in the app
  const s = sign2({ ...complianceSamples(base2, "0100")[0]!, id: "SMP-JEDDAH-LIVE-1", uuid: crypto.randomUUID() }, readCertificate(prod2.token).base64);
  show(`${s.inv.id} (reporting, ICV ${s.inv.icv})`, await reportInvoice("sandbox", prod2, s.xml, s.hash, s.inv.uuid));
}

main().catch((e) => { console.log("✗ crashed:", e); failed++; }).finally(() => {
  writeFileSync(join(OUT, "answers.json"), JSON.stringify(answers, null, 1));
  console.log(`\n${failed ? `${failed} rejected` : "all accepted"} — XML and ZATCA's answers in ${OUT}`);
  if (failed) process.exitCode = 1;
});
