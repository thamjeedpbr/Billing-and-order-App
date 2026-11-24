import Decimal from "decimal.js";
import { validGstin } from "./states";

/**
 * India GST e-invoice (IRP, schema INV-01 v1.1 — docs/modules/tax-and-invoice-templates.md §India e-invoice) and the
 * e-way bill that rides on it. Pure: the service reads the bill and this file builds the JSON the IRP takes (API or
 * the portal's bulk upload), checks it the way the IRP would, and reads the IRP's answer. tests/einvoice.test.ts.
 */

export type EinvDocType = "INV" | "CRN" | "DBN";
export type SupplyType = "B2B" | "SEZWP" | "SEZWOP" | "EXPWP" | "EXPWOP" | "DEXP";

export type EinvParty = {
  gstin: string; legalName: string; tradeName?: string | null;
  addr1: string; addr2?: string | null; place: string; pin: string | number; state: string;
  phone?: string | null; email?: string | null;
};
export type EinvItem = {
  name: string; isService: boolean; hsn: string; qty: Decimal.Value; unit: string;
  /** Price per unit before discount, tax excluded. */
  unitPrice: Decimal.Value;
  /** Gross amount (qty × unit price) and the discount on it; taxable = gross − discount. */
  gross: Decimal.Value; discount: Decimal.Value; taxable: Decimal.Value;
  rate: Decimal.Value; igst: Decimal.Value; cgst: Decimal.Value; sgst: Decimal.Value; cessRate?: Decimal.Value; cess: Decimal.Value;
};
export type EinvTransport = {
  /** 1 road, 2 rail, 3 air, 4 ship. */
  mode?: "1" | "2" | "3" | "4" | null;
  distance: number; transporterId?: string | null; transporterName?: string | null;
  docNo?: string | null; docDate?: string | null; vehicleNo?: string | null; vehicleType?: "R" | "O" | null;
  /** Exports: PIN code of the port the goods leave from (the e-way bill's "to" PIN). */
  exportPortPin?: string | null;
};
export type EinvDoc = {
  type: EinvDocType; supplyType: SupplyType; no: string;
  /** A sale to an unregistered buyer: never an e-invoice, but it may need an e-way bill (buyer GSTIN "URP"). */
  b2c?: boolean;
  /** YYYY-MM-DD */
  date: string;
  reverseCharge?: boolean; igstOnIntra?: boolean;
  seller: EinvParty;
  /** Place of supply: a 2-digit state code; 96 for exports. */
  buyer: EinvParty & { pos: string };
  ship?: EinvParty | null;
  items: EinvItem[];
  otherCharges?: Decimal.Value; roundOff?: Decimal.Value; total: Decimal.Value;
  /** A credit / debit note: the invoice it corrects. */
  preceding?: { no: string; date: string } | null;
  export?: { country: string; port?: string | null; shippingBillNo?: string | null; shippingBillDate?: string | null; currency?: string | null } | null;
  /** Ask the IRP for the e-way bill with the IRN (goods only). */
  ewb?: EinvTransport | null;
};

const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
const n2 = (v: Decimal.Value | null | undefined) => D(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
const n3 = (v: Decimal.Value | null | undefined) => D(v).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toNumber();
/** YYYY-MM-DD → DD/MM/YYYY, as the IRP writes dates. */
export const irpDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const clip = (v: string | null | undefined, n: number) => { const t = (v ?? "").replace(/\s+/g, " ").trim(); return t ? t.slice(0, n) : undefined; };
const pin = (v: string | number) => Number(String(v).replace(/\D/g, "").slice(0, 6)) || 999999;
/** State codes go as two digits ("07"), matching the GSTIN's first two. */
const st = (v: string) => (/^\d{1,2}$/.test(v) ? v.padStart(2, "0") : v);

function party(p: EinvParty, buyer?: string) {
  return {
    Gstin: p.gstin, LglNm: clip(p.legalName, 100)!, ...(clip(p.tradeName, 100) ? { TrdNm: clip(p.tradeName, 100) } : {}),
    ...(buyer ? { Pos: st(buyer) } : {}),
    Addr1: clip(p.addr1, 100) ?? "-", ...(clip(p.addr2, 100) ? { Addr2: clip(p.addr2, 100) } : {}),
    Loc: (clip(p.place, 50) ?? "-").padEnd(3, "."), Pin: pin(p.pin), Stcd: st(p.state),
    ...(p.phone && /^\d{6,12}$/.test(p.phone.replace(/\D/g, "")) ? { Ph: p.phone.replace(/\D/g, "").slice(-12) } : {}),
    ...(p.email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.email) ? { Em: p.email.slice(0, 100) } : {}),
  };
}

/** The INV-01 JSON of one document. */
export function einvoiceJson(doc: EinvDoc) {
  const items = doc.items.map((it, i) => {
    // the IRP checks AssAmt = TotAmt − Discount exactly, so the discount is what is left after rounding
    const tot = n2(it.gross), ass = n2(it.taxable), disc = n2(D(tot).minus(ass));
    const igst = n2(it.igst), cgst = n2(it.cgst), sgst = n2(it.sgst), cess = n2(it.cess);
    return {
      SlNo: String(i + 1), PrdDesc: clip(it.name, 300) ?? "Item", IsServc: it.isService ? "Y" : "N", HsnCd: it.hsn,
      Qty: n3(it.qty), ...(it.isService ? {} : { Unit: it.unit }), UnitPrice: n3(it.unitPrice), TotAmt: tot, Discount: disc, AssAmt: ass,
      GstRt: n3(it.rate), IgstAmt: igst, CgstAmt: cgst, SgstAmt: sgst, CesRt: n3(it.cessRate ?? 0), CesAmt: cess,
      TotItemVal: n2(D(ass).plus(igst).plus(cgst).plus(sgst).plus(cess)),
    };
  });
  const sum = (k: "AssAmt" | "IgstAmt" | "CgstAmt" | "SgstAmt" | "CesAmt") => n2(items.reduce((a, x) => a.plus(x[k]), D(0)));
  const exp = doc.export;
  const t = doc.ewb;
  return {
    Version: "1.1",
    TranDtls: { TaxSch: "GST", SupTyp: doc.supplyType, RegRev: doc.reverseCharge ? "Y" : "N", IgstOnIntra: doc.igstOnIntra ? "Y" : "N" },
    DocDtls: { Typ: doc.type, No: doc.no.toUpperCase(), Dt: irpDate(doc.date) },
    SellerDtls: party(doc.seller),
    BuyerDtls: party(doc.buyer, doc.buyer.pos),
    ...(doc.ship ? { ShipDtls: party(doc.ship) } : {}),
    ItemList: items,
    ValDtls: {
      AssVal: sum("AssAmt"), CgstVal: sum("CgstAmt"), SgstVal: sum("SgstAmt"), IgstVal: sum("IgstAmt"), CesVal: sum("CesAmt"),
      OthChrg: n2(doc.otherCharges), RndOffAmt: n2(doc.roundOff), TotInvVal: n2(doc.total),
    },
    ...(doc.preceding ? { RefDtls: { PrecDocDtls: [{ InvNo: doc.preceding.no.toUpperCase(), InvDt: irpDate(doc.preceding.date) }] } } : {}),
    ...(exp ? { ExpDtls: { CntCode: exp.country, ...(exp.port ? { Port: exp.port } : {}), ...(exp.shippingBillNo ? { ShipBNo: exp.shippingBillNo } : {}), ...(exp.shippingBillDate ? { ShipBDt: irpDate(exp.shippingBillDate) } : {}), ...(exp.currency ? { ForCur: exp.currency } : {}) } } : {}),
    ...(t ? { EwbDtls: {
      Distance: Math.max(0, Math.round(t.distance)),
      ...(t.transporterId ? { TransId: t.transporterId } : {}), ...(t.transporterName ? { TransName: clip(t.transporterName, 100) } : {}),
      ...(t.mode ? { TransMode: t.mode } : {}), ...(t.docNo ? { TransDocNo: clip(t.docNo, 15) } : {}), ...(t.docDate ? { TransDocDt: irpDate(t.docDate) } : {}),
      ...(t.vehicleNo ? { VehNo: t.vehicleNo.replace(/[\s-]/g, "").toUpperCase(), VehType: t.vehicleType ?? "R" } : {}),
    } } : {}),
  };
}

export type EinvJson = ReturnType<typeof einvoiceJson>;

/** The IRP's document number rule: 1–16 characters, letters, digits, "/" and "-", not starting with 0, / or -. */
export const DOC_NO_RE = /^[a-zA-Z1-9][a-zA-Z0-9/-]{0,15}$/;
const VEHICLE_RE = /^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}$|^TR[A-Z0-9]{6,12}$|^(DF|BP|NP)[A-Z0-9]{4,12}$/;

/** What the IRP would reject, in words a shopkeeper can act on (checked before anything is sent). */
export function einvoiceProblems(doc: EinvDoc, opts: { today?: string; maxAgeDays?: number | null } = {}, j: EinvJson = einvoiceJson(doc)): string[] {
  const out: string[] = [];
  if (doc.b2c) return ["The customer has no GSTIN — a sale to an unregistered buyer is not an e-invoice."];
  if (!DOC_NO_RE.test(doc.no)) out.push(`Bill number "${doc.no}" doesn't fit the e-invoice rule (up to 16 letters, digits, / or -, not starting with 0, / or -) — change the number series in Settings › Numbering.`);
  if (!validGstin(doc.seller.gstin)) out.push("Your GSTIN in Settings › Business is missing or not valid.");
  if (doc.supplyType === "B2B" || doc.supplyType === "SEZWP" || doc.supplyType === "SEZWOP" || doc.supplyType === "DEXP") {
    if (!validGstin(doc.buyer.gstin)) out.push("The customer's GSTIN is missing or not valid — e-invoices are for registered buyers (or exports).");
  } else if (doc.buyer.gstin !== "URP") out.push("An export buyer's GSTIN must be URP.");
  if (doc.buyer.gstin === doc.seller.gstin) out.push("The customer's GSTIN is your own.");
  if (!/^\d{6}$/.test(String(doc.seller.pin).replace(/\D/g, ""))) out.push("Your shop's PIN code (Settings › Locations) is missing.");
  if (doc.supplyType.startsWith("EXP") ? false : !/^\d{6}$/.test(String(doc.buyer.pin).replace(/\D/g, ""))) out.push("The customer's PIN code (their billing address) is missing.");
  if (!doc.items.length) out.push("The bill has no items.");
  for (const [i, it] of doc.items.entries()) {
    const hsn = it.hsn.replace(/\s/g, "");
    if (!/^\d{4}(\d{2})?(\d{2})?$/.test(hsn)) out.push(`Line ${i + 1} (${it.name}): HSN / SAC code missing or not 4, 6 or 8 digits.`);
    else if (it.isService !== hsn.startsWith("99")) out.push(`Line ${i + 1} (${it.name}): HSN ${hsn} ${hsn.startsWith("99") ? "is a service code (SAC)" : "is a goods code"}.`);
  }
  // intra-state = CGST + SGST (equal), inter-state / export / SEZ = IGST (IRP errors 2172, 2174, 2227)
  const intra = st(doc.seller.state) === st(doc.buyer.pos) && !doc.supplyType.startsWith("EXP") && !doc.supplyType.startsWith("SEZ") && !doc.igstOnIntra;
  for (const [i, it] of j.ItemList.entries()) {
    if (intra && it.IgstAmt > 0) out.push(`Line ${i + 1}: IGST on a sale within your state — the tax should be CGST + SGST (check the customer's state).`);
    if (!intra && (it.CgstAmt > 0 || it.SgstAmt > 0)) out.push(`Line ${i + 1}: CGST / SGST on a sale to another state, export or SEZ — the tax should be IGST.`);
    if (Math.abs(it.CgstAmt - it.SgstAmt) > 0.01) out.push(`Line ${i + 1}: CGST and SGST are not equal.`);
  }
  if (opts.today) {
    const age = (Date.parse(`${opts.today}T00:00:00Z`) - Date.parse(`${doc.date}T00:00:00Z`)) / 86400000;
    if (age < 0) out.push("The bill is dated in the future.");
    else if (opts.maxAgeDays && age > opts.maxAgeDays) out.push(`The bill is ${age} days old — with turnover of ₹10 crore or more the IRP takes bills up to ${opts.maxAgeDays} days old.`);
  }
  // the IRP allows ±1 between the totals and the sum of the lines
  const lines = j.ItemList.reduce((a, x) => a.plus(x.TotItemVal), D(0));
  if (D(j.ValDtls.TotInvVal).minus(lines.plus(j.ValDtls.OthChrg).plus(j.ValDtls.RndOffAmt)).abs().gt(1)) out.push("Bill total doesn't match its lines (more than ₹1 apart).");
  if (doc.ewb) {
    if (doc.items.every((it) => it.isService)) out.push("An e-way bill is for goods; this bill has only services.");
    if (doc.ewb.vehicleNo && !VEHICLE_RE.test(doc.ewb.vehicleNo.replace(/[\s-]/g, "").toUpperCase())) out.push(`Vehicle number "${doc.ewb.vehicleNo}" is not in the format KL07AB1234.`);
    if (doc.ewb.transporterId && !validGstin(doc.ewb.transporterId) && !/^88\d{13}$|^[0-9]{2}[A-Z0-9]{13}$/.test(doc.ewb.transporterId)) out.push("Transporter ID must be a GSTIN or TRANSIN.");
    if (!doc.ewb.vehicleNo && !doc.ewb.transporterId) out.push("For the e-way bill give a vehicle number, or a transporter ID.");
    if (doc.ewb.distance > 4000) out.push("Distance can be at most 4000 km.");
  }
  return out;
}

/** The portal's bulk upload (e-Invoice › Bulk Upload): a plain JSON array of INV-01 documents, at most 2 MB. */
export function einvoiceBulkFile(docs: EinvJson[]): string {
  return JSON.stringify(docs);
}
export const EINV_BULK_MAX_BYTES = 2 * 1024 * 1024;

/** What the IRP gives back, typed in or pasted from the portal / its Excel: IRN 64 hex, Ack no 15 digits. */
export function parseIrpResult(v: { irn?: string; ackNo?: string; ackDate?: string }): { irn: string; ackNo: string; ackDate: string } | string {
  const irn = (v.irn ?? "").trim().toLowerCase(), ackNo = (v.ackNo ?? "").replace(/\s/g, "");
  if (!/^[0-9a-f]{64}$/.test(irn)) return "The IRN is 64 letters and digits (0-9, a-f).";
  if (!/^\d{12,20}$/.test(ackNo)) return "The Ack no is the 15-digit number the IRP gave.";
  const raw = (v.ackDate ?? "").trim();
  const m = raw.match(/^(\d{2})[/-](\d{2})[/-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i) ?? null;
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  let at: string | null = null;
  if (m) { let h = Number(m[4] ?? 0); if (m[7]) { const pm = m[7].toUpperCase() === "PM"; h = h === 12 ? (pm ? 12 : 0) : pm ? h + 12 : h; } at = `${m[3]}-${m[2]}-${m[1]}T${String(h).padStart(2, "0")}:${m[5] ?? "00"}:${m[6] ?? "00"}+05:30`; }
  else if (iso) at = `${iso[1]}-${iso[2]}-${iso[3]}T${iso[4] ?? "00"}:${iso[5] ?? "00"}:${iso[6] ?? "00"}+05:30`;
  if (!at || Number.isNaN(Date.parse(at))) return "The Ack date is like 24/11/2026 14:05 (or 2026-11-24 14:05:00).";
  return { irn, ackNo, ackDate: new Date(at).toISOString() };
}
