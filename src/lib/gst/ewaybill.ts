import Decimal from "decimal.js";
import { validGstin } from "./states";
import type { EinvDoc, EinvTransport } from "./einvoice";

/**
 * India e-way bill (rule 138; NIC EWB API v1.03 — docs/modules/tax-and-invoice-templates.md §India e-way bill).
 * Pure: from the same document the e-invoice uses (`EinvDoc`, a B2C bill with buyer GSTIN "URP") it builds
 *   • the API's GENEWAYBILL payload,
 *   • the portal's bulk-upload file ({"version":"1.1.1026","billLists":[…]}: a few fields renamed),
 *   • the e-invoice system's "EWB by IRN" payload (a seller on e-invoicing must use this for B2B / export invoices),
 * and checks it the way the portal would. tests/einvoice.test.ts.
 */

/** Consignment value above which an e-way bill is needed (₹50,000; a state may set more for movement inside it). */
export const EWB_LIMIT = 50000;
export const EWB_BULK_VERSION = "1.1.1026";
/** 1 road, 2 rail, 3 air, 4 ship, 5 in transit, 6 metro rail (from 1 Nov 2026; API production date not announced). */
export const TRANS_MODES: Record<string, string> = { "1": "Road", "2": "Rail", "3": "Air", "4": "Ship" };

const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
const n2 = (v: Decimal.Value | null | undefined) => D(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
const n3 = (v: Decimal.Value | null | undefined) => D(v).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toNumber();
const irpDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const clip = (v: string | null | undefined, n: number) => (v ?? "").replace(/[^\w\s#,\-/.]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const pinOf = (v: string | number) => Number(String(v).replace(/\D/g, "").slice(0, 6)) || 0;
const vehicle = (v: string | null | undefined) => (v ?? "").replace(/[\s-]/g, "").toUpperCase();

export const VEHICLE_RE = /^([A-Z]{2}\d{2}[A-Z]{0,3}\d{4}|[A-Z]{3}\d{4}|[A-Z]{2}\d{3}[A-Z]\d{4}|\d{2}BH\d{4}[A-Z]{1,2}|DF[A-Z0-9]{6}|(TM|TR|BP|NP)[A-Z0-9]{5,13})$/;

/** Value that counts for the ₹50,000 rule: taxable value plus GST and cess, exempt / nil lines left out (rule 138 Expl. 2). */
export function consignmentValue(doc: Pick<EinvDoc, "items" | "supplyType">) {
  const zeroRatedSupply = doc.supplyType !== "B2B"; // exports / SEZ: untaxed lines are zero-rated, not exempt
  return doc.items.filter((i) => zeroRatedSupply || !D(i.rate).isZero())
    .reduce((a, i) => a.plus(D(i.taxable)).plus(i.igst).plus(i.cgst).plus(i.sgst).plus(i.cess), D(0));
}

/** Days an e-way bill lasts: 1 per 200 km (20 km for over-dimensional cargo), at least 1; it ends at midnight. */
export function ewbValidDays(km: number, odc = false) {
  return Math.max(1, Math.ceil(Math.max(km, 1) / (odc ? 20 : 200)));
}

/** When an e-way bill made at `madeAt` (ISO) for `km` ends: 23:59 India time, ewbValidDays later. */
export function ewbValidTill(madeAt: string, km: number, odc = false): string {
  const ist = new Date(Date.parse(madeAt) + 5.5 * 3600 * 1000);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + ewbValidDays(km, odc), 23, 59, 0) - 5.5 * 3600 * 1000).toISOString();
}

function partB(t: EinvTransport | null | undefined) {
  const v = vehicle(t?.vehicleNo);
  return {
    transporterId: t?.transporterId?.toUpperCase() ?? "", transporterName: clip(t?.transporterName, 100),
    transDocNo: clip(t?.docNo, 15), transDocDate: t?.docDate ? irpDate(t.docDate) : "",
    transMode: v || t?.docNo ? (t?.mode ?? "1") : "", transDistance: String(Math.max(0, Math.round(t?.distance ?? 0))),
    vehicleNo: v, vehicleType: v ? (t?.vehicleType ?? "R") : "",
  };
}

/** The GENEWAYBILL payload (the `data` before encryption). */
export function ewbJson(doc: EinvDoc) {
  const exp = doc.supplyType.startsWith("EXP");
  const sez = doc.supplyType.startsWith("SEZ");
  const inter = doc.seller.state !== doc.buyer.state || exp || sez || !!doc.igstOnIntra;
  const t = doc.ewb;
  const items = doc.items.slice(0, 250).map((i) => {
    const rate = n3(i.rate);
    return {
      productName: clip(i.name, 100), productDesc: clip(i.name, 100), hsnCode: Number(i.hsn.replace(/\D/g, "")), quantity: n3(i.qty), qtyUnit: i.isService ? "OTH" : i.unit,
      cgstRate: inter ? 0 : rate / 2, sgstRate: inter ? 0 : rate / 2, igstRate: inter ? rate : 0, cessRate: n3(i.cessRate ?? 0), cessNonadvol: 0, taxableAmount: n2(i.taxable),
    };
  });
  const sum = (k: "taxable" | "igst" | "cgst" | "sgst" | "cess") => n2(doc.items.reduce((a, i) => a.plus(D(i[k])), D(0)));
  const lines = D(sum("taxable")).plus(sum("igst")).plus(sum("cgst")).plus(sum("sgst")).plus(sum("cess"));
  return {
    supplyType: "O", subSupplyType: exp ? "3" : "1", subSupplyDesc: "", docType: "INV", docNo: doc.no, docDate: irpDate(doc.date),
    fromGstin: doc.seller.gstin, fromTrdName: clip(doc.seller.legalName, 100), fromAddr1: clip(doc.seller.addr1, 120), fromAddr2: clip(doc.seller.addr2, 120),
    fromPlace: clip(doc.seller.place, 50), fromPincode: pinOf(doc.seller.pin), actFromStateCode: Number(doc.seller.state), fromStateCode: Number(doc.seller.state),
    toGstin: doc.buyer.gstin, toTrdName: clip(doc.buyer.legalName, 100), toAddr1: clip(doc.ship?.addr1 ?? doc.buyer.addr1, 120), toAddr2: clip(doc.ship?.addr2 ?? doc.buyer.addr2, 120),
    toPlace: clip(doc.ship?.place ?? doc.buyer.place, 50),
    // exports: the port of exit's PIN; SEZ: state 99, the actual state as ship-to
    toPincode: exp ? pinOf(t?.exportPortPin ?? 0) : pinOf(doc.ship?.pin ?? doc.buyer.pin),
    actToStateCode: exp ? 99 : Number(doc.ship?.state ?? doc.buyer.state), toStateCode: exp || sez ? 99 : Number(doc.buyer.state),
    transactionType: doc.ship ? 2 : 1,
    totalValue: sum("taxable"), cgstValue: sum("cgst"), sgstValue: sum("sgst"), igstValue: sum("igst"), cessValue: sum("cess"), cessNonAdvolValue: 0,
    otherValue: n2(D(doc.total).minus(lines)), totInvValue: n2(doc.total),
    ...partB(t),
    itemList: items,
  };
}
export type EwbJson = ReturnType<typeof ewbJson>;

/** The portal's bulk-upload file (EWB → Generate bulk) for one or more bills. */
export function ewbBulkFile(userGstin: string, bills: EwbJson[]) {
  return {
    version: EWB_BULK_VERSION,
    billLists: bills.map(({ transactionType, actFromStateCode, actToStateCode, cessNonAdvolValue, otherValue, subSupplyType, transMode, transDistance, itemList, ...b }) => ({
      userGstin, ...b, subSupplyType: Number(subSupplyType), transType: transactionType, actualFromStateCode: actFromStateCode, actualToStateCode: actToStateCode,
      TotNonAdvolVal: cessNonAdvolValue, OthValue: otherValue, mainHsnCode: String(itemList.find((i) => !String(i.hsnCode).startsWith("99"))?.hsnCode ?? itemList[0]?.hsnCode ?? ""),
      transMode: transMode ? Number(transMode) : "", transDistance: Number(transDistance),
      itemList: itemList.map((i, n) => ({ itemNo: n + 1, ...i, hsnCode: String(i.hsnCode) })),
    })),
  };
}

/** The e-invoice system's "Generate EWB by IRN" payload. */
export function ewbByIrnJson(irn: string, t: EinvTransport) {
  const v = vehicle(t.vehicleNo);
  const road = (t.mode ?? "1") === "1";
  return {
    Irn: irn, Distance: Math.max(0, Math.round(t.distance)),
    ...(t.transporterId ? { TransId: t.transporterId.toUpperCase() } : {}), ...(t.transporterName ? { TransName: clip(t.transporterName, 100) } : {}),
    ...(v || t.docNo ? { TransMode: t.mode ?? "1" } : {}),
    ...(t.docNo ? { TransDocNo: clip(t.docNo, 15), ...(t.docDate ? { TransDocDt: irpDate(t.docDate) } : {}) } : {}),
    ...(road && v ? { VehNo: v, VehType: t.vehicleType ?? "R" } : {}),
  };
}

/** What the portal would reject, in words a shopkeeper can act on. `today` is YYYY-MM-DD in India. */
export function ewbProblems(doc: EinvDoc, today: string): string[] {
  const out: string[] = [];
  const t = doc.ewb;
  if (doc.type !== "INV") out.push("An e-way bill is for an invoice, not a credit or debit note.");
  if (!/^[A-Za-z0-9/-]{1,16}$/.test(doc.no)) out.push(`Bill number "${doc.no}" is longer than 16 characters or has characters other than letters, digits, / and -.`);
  const age = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${doc.date}T00:00:00Z`)) / 86400000;
  if (age > 180) out.push("The bill is more than 180 days old — no e-way bill can be made for it.");
  if (age < 0) out.push("The bill is dated in the future.");
  if (!validGstin(doc.seller.gstin)) out.push("Your GSTIN in Settings › Business is missing or not valid.");
  if (doc.buyer.gstin !== "URP" && !validGstin(doc.buyer.gstin)) out.push("The customer's GSTIN is not valid (leave it empty for an unregistered buyer).");
  if (!/^[1-9]\d{5}$/.test(String(doc.seller.pin))) out.push("Your shop's PIN code (Settings › Locations) is missing.");
  if (doc.supplyType.startsWith("EXP")) { if (!/^[1-9]\d{5}$/.test(String(t?.exportPortPin ?? ""))) out.push("For an export give the PIN code of the port the goods leave from."); }
  else if (!/^[1-9]\d{5}$/.test(String(doc.ship?.pin ?? doc.buyer.pin).replace(/\D/g, ""))) out.push("The delivery PIN code (the customer's address) is missing.");
  if (!doc.items.some((i) => !i.isService && /^\d{4,8}$/.test(i.hsn))) out.push("At least one item needs a goods HSN code — an e-way bill is for goods.");
  if (doc.items.length > 250) out.push("An e-way bill takes at most 250 items.");
  if (!t) { out.push("Fill in the transport details."); return out; }
  if (t.distance < 0 || t.distance > 4000) out.push("Distance must be 0 (worked out by the portal) to 4000 km.");
  const v = vehicle(t.vehicleNo);
  const mode = t.mode ?? "1";
  if (!v && !t.docNo && !t.transporterId) out.push("Give a vehicle number (own vehicle), or the transporter's ID (they add the vehicle later).");
  if (v && !VEHICLE_RE.test(v)) out.push(`Vehicle number "${t.vehicleNo}" is not in the format KL07AB1234.`);
  if (mode === "1" && t.docNo && !v && !t.transporterId) out.push("By road, give the vehicle number.");
  if (mode !== "1" && (v || t.docNo) && !(t.docNo && t.docDate)) out.push(`By ${TRANS_MODES[mode]?.toLowerCase() ?? "this mode"}, the transport document number and date are needed.`);
  if (t.docDate && t.docDate < doc.date) out.push("The transport document date is before the bill date.");
  if (t.transporterId && !validGstin(t.transporterId) && !/^\d{2}[A-Z0-9]{13}$/.test(t.transporterId.toUpperCase())) out.push("Transporter ID must be a GSTIN or a 15-character TRANSIN.");
  return out;
}

/** "25/09/2018 10:30:00 AM" (EWB API) or "2020-04-24 11:28:00" (EWB by IRN), India time → ISO. */
export function ewbTime(v: string | null | undefined): string | null {
  const s = (v ?? "").trim();
  let m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{1,2})[:.](\d{2})[:.](\d{2})\s*(AM|PM)?$/i);
  if (m) {
    let h = Number(m[4]); if (m[7]) { const pm = m[7].toUpperCase() === "PM"; if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
    return new Date(`${m[3]}-${m[2]}-${m[1]}T${String(h).padStart(2, "0")}:${m[5]}:${m[6]}+05:30`).toISOString();
  }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/);
  if (m) return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+05:30`).toISOString();
  return null;
}
