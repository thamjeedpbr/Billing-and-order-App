/**
 * ZATCA developer-sandbox check (docs/modules/tax-and-invoice-templates.md §ZATCA Phase 2): runs the app's own CSR,
 * signing and Fatoora API code end to end against https://gw-fatoora.zatca.gov.sa/e-invoicing/developer-portal with
 * the sandbox OTP — onboarding, the six compliance samples, bills shaped like real ones (several lines, bill discount,
 * exempt / zero-rated with VATEX, Arabic names, a credit note, an export), production CSID, then one reported and one
 * cleared bill. Test data only. Exit code 1 if ZATCA rejects anything.
 *   pnpm zatca:sandbox [out-dir]     (the signed XML and ZATCA's answers are written to out-dir, default a temp dir)
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCsr, newPrivateKey, readCertificate, spki } from "@/lib/zatca/csr";
import { complianceCsid, complianceCheck, productionCsid, reportInvoice, clearInvoice, SANDBOX_OTP, type FatooraResult } from "@/lib/zatca/api";
import { signInvoice } from "@/lib/zatca/sign";
import { FIRST_PIH, type ZatcaInvoice, type ZatcaLine } from "@/lib/zatca/ubl";
import { complianceSamples, lineCategory } from "@/lib/services/zatca";
import { b64 } from "@/lib/zatca/der";
import { secp256k1 } from "@noble/curves/secp256k1.js";

const OUT = process.argv[2] ?? mkdtempSync(join(tmpdir(), "zatca-sandbox-"));
const VAT = "399999999900003"; // ZATCA's sample VAT number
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
  const extra: Array<Omit<ZatcaInvoice, "icv" | "pih">> = [
    { ...base, ...plain, kind: "simplified", type: "invoice", id: "SMP-RICH-1", uuid: crypto.randomUUID(), lines: rich },
    { ...base, ...plain, kind: "standard", type: "invoice", id: "STD-RICH-1", uuid: crypto.randomUUID(), deliveryDate: base.issueDate, lines: rich,
      buyer: { name: "شركة الاختبار التجارية", vatNumber: "300000000000003", address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Jeddah", postalZone: "23333" } } },
    { ...base, ...plain, kind: "simplified", type: "credit", id: "SMP-RICH-CN-1", uuid: crypto.randomUUID(), reason: "Customer returned one charger", billingRef: { id: "SMP-RICH-1", issueDate: base.issueDate }, lines: [{ ...rich[0]!, quantity: "1" }] },
    { ...base, ...plain, kind: "simplified", type: "invoice", id: "SMP-EXPORT-1", uuid: crypto.randomUUID(), buyer: { name: "Dubai Buyer LLC", vatNumber: null, address: abroad },
      lines: [{ name: "Phone", quantity: 1, unitCode: "PCE", price: 1000, cat: "Z", rate: 0, exemptionCode: "VATEX-SA-32", exemptionReason: "Export of goods" }] },
  ];
  let pih = FIRST_PIH, icv = 0;
  const sign = (inv: Omit<ZatcaInvoice, "icv" | "pih">, certificate: string) => {
    const full = { ...inv, icv: ++icv, pih } as ZatcaInvoice;
    const s = signInvoice(full, key, certificate, new Date());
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
}

main().catch((e) => { console.log("✗ crashed:", e); failed++; }).finally(() => {
  writeFileSync(join(OUT, "answers.json"), JSON.stringify(answers, null, 1));
  console.log(`\n${failed ? `${failed} rejected` : "all accepted"} — XML and ZATCA's answers in ${OUT}`);
  if (failed) process.exitCode = 1;
});
