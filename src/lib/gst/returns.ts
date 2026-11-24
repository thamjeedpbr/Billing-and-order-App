import Decimal from "decimal.js";
import { stateCode, validGstin } from "./states";

/**
 * GSTR-1 and GSTR-3B from billed lines (docs/modules/reports.md §GST returns). Pure: the report service reads one row
 * per line (what the bill stored at billing time, bill discount already applied) and this file sorts the lines into the
 * return's tables and builds the JSON the GST portal takes (GSTR-1 → Prepare offline → Upload).
 *
 * Amounts arrive as strings and are added with decimal.js; every figure is rounded to 2 dp once, after it is summed.
 */

/** One outward line: a final invoice line or a credit-note line (values positive; `kind` gives the sign). */
export type OutLine = {
  docId: number; kind: "sale" | "credit"; docNo: string; date: string; docValue: string;
  /** Credit notes: the invoice the goods came back from. */
  parentValue?: string | null;
  party: string; gstType: string; gstin: string | null; partyState: string | null; ownState: string | null;
  hsn: string | null; product: string; unit: string | null; qty: string;
  taxable: string; cgst: string; sgst: string; igst: string; cess: string;
  /** GST rate of the line: IGST, or CGST + SGST; for export / SEZ lines billed without tax, the category's rate. */
  rate: string; category: string | null;
};

/** One inward line: a billed purchase line or a debit-note line (values positive). */
export type InLine = {
  kind: "purchase" | "debit"; gstType: string; partyState: string | null; ownState: string | null;
  taxable: string; cgst: string; sgst: string; igst: string; cess: string; rate: string; category: string | null;
};

/** A numbered sale or credit note in the period, for Table 13 (documents issued). */
export type IssuedDoc = { kind: "sale" | "credit"; docNo: string; cancelled: boolean };

export type Amounts = { txval: number; iamt: number; camt: number; samt: number; csamt: number };
export type Item = Amounts & { rt: number };
export type Invoice = { docId: number; no: string; date: string; value: number; pos: string | null; party: string; gstin: string | null; invTyp: "R" | "SEWP" | "SEWOP"; inter: boolean; items: Item[] };
export type B2csRow = Item & { splyTy: "INTRA" | "INTER"; pos: string | null };
export type CdnurNote = Invoice & { typ: "B2CL" | "EXPWP" | "EXPWOP" };
export type ExportInvoice = Invoice & { expTyp: "WPAY" | "WOPAY" };
export type NilRow = { splyTy: "INTRB2B" | "INTRAB2B" | "INTRB2C" | "INTRAB2C"; nil: number; expt: number; ngsup: number };
export type HsnRow = Amounts & { hsn: string; desc: string; uqc: string; qty: number; rt: number };
export type DocSeries = { nature: 1 | 5; label: string; from: string; to: string; total: number; cancelled: number };
export type Issue = { docId?: number; docNo?: string; party?: string; problem: string };

export type Gstr1 = {
  b2b: Invoice[]; b2cl: Invoice[]; b2cs: B2csRow[]; cdnr: Invoice[]; cdnur: CdnurNote[]; exp: ExportInvoice[];
  nil: NilRow[]; hsnB2b: HsnRow[]; hsnB2c: HsnRow[]; docs: DocSeries[]; issues: Issue[];
};

/** Inter-state invoices to unregistered buyers above this go to B2CL (₹1 lakh since 1 Aug 2024; ₹2.5 lakh before). */
export const B2CL_LIMIT = 100000;

const D = (v: string | number | null | undefined) => new Decimal(v || 0);
const r2 = (d: Decimal) => d.toDecimalPlaces(2).toNumber();
const isNonGst = (c: string | null) => /non[\s-]?gst/i.test(c ?? "");
const isExempt = (c: string | null) => /exempt/i.test(c ?? "");

type Acc = { txval: Decimal; iamt: Decimal; camt: Decimal; samt: Decimal; csamt: Decimal };
const acc = (): Acc => ({ txval: D(0), iamt: D(0), camt: D(0), samt: D(0), csamt: D(0) });
function add(a: Acc, l: { taxable: string; igst: string; cgst: string; sgst: string; cess: string }, sign: 1 | -1) {
  a.txval = a.txval.plus(D(l.taxable).mul(sign)); a.iamt = a.iamt.plus(D(l.igst).mul(sign)); a.camt = a.camt.plus(D(l.cgst).mul(sign));
  a.samt = a.samt.plus(D(l.sgst).mul(sign)); a.csamt = a.csamt.plus(D(l.cess).mul(sign));
}
const out = (a: Acc): Amounts => ({ txval: r2(a.txval), iamt: r2(a.iamt), camt: r2(a.camt), samt: r2(a.samt), csamt: r2(a.csamt) });
const rateKey = (r: string) => D(r).toDecimalPlaces(3).toNumber();

/** The party as the return sees it. A GSTIN makes a buyer registered (B2B); export buyers never are. */
function partyOf(l: { gstType: string; gstin: string | null }) {
  const gstin = (l.gstin ?? "").trim().toUpperCase() || null;
  const exp = l.gstType === "export";
  return { gstin: exp ? null : gstin, registered: !exp && !!gstin, sez: l.gstType === "sez", exp, composition: l.gstType === "composition" };
}

/** Our state: the location's GST state code, else the first two digits of the business GSTIN. */
export function ownStateOf(locationState: string | null, businessGstin: string | null): string | null {
  return stateCode(locationState) ?? (validGstin(businessGstin) ? businessGstin!.trim().slice(0, 2) : null);
}

/**
 * Inter-state when IGST was charged; for a line without tax, when the buyer's state differs from ours. The place of
 * supply is the buyer's state for inter-state lines (address, else their GSTIN), ours otherwise.
 */
function placeOf(l: OutLine, gstin: string | null): { inter: boolean; pos: string | null } {
  const theirs = stateCode(l.partyState) ?? (gstin && /^\d{2}/.test(gstin) ? gstin.slice(0, 2) : null);
  const taxedLocal = D(l.cgst).abs().gt(0.001) || D(l.sgst).abs().gt(0.001);
  const inter = D(l.igst).abs().gt(0.001) || (!taxedLocal && !!theirs && !!l.ownState && theirs !== l.ownState);
  return { inter, pos: inter ? theirs : l.ownState };
}

/** GST unit codes (UQC) for the units a shop usually has; anything else is OTH. SAC codes (99…) are services: NA. */
const UQC: Record<string, string> = {
  pcs: "PCS", pc: "PCS", piece: "PCS", pieces: "PCS", nos: "NOS", no: "NOS", number: "NOS", numbers: "NOS", unit: "UNT", units: "UNT",
  kg: "KGS", kgs: "KGS", kilogram: "KGS", kilograms: "KGS", g: "GMS", gm: "GMS", gms: "GMS", gram: "GMS", grams: "GMS",
  l: "LTR", ltr: "LTR", litre: "LTR", litres: "LTR", liter: "LTR", ml: "MLT", millilitre: "MLT", m: "MTR", mtr: "MTR", metre: "MTR", meter: "MTR",
  doz: "DOZ", dozen: "DOZ", box: "BOX", boxes: "BOX", pack: "PAC", packet: "PAC", pkt: "PAC", set: "SET", sets: "SET", bag: "BAG", bags: "BAG",
  btl: "BTL", bottle: "BTL", bottles: "BTL", pair: "PRS", pairs: "PRS", roll: "ROL", rolls: "ROL", can: "CAN", tin: "CAN", ton: "TON", tonne: "TON",
  qtl: "QTL", quintal: "QTL", sqft: "SQF", sqm: "SQM", cm: "CMS", bundle: "BDL", carton: "CTN", ctn: "CTN", tube: "TUB", tray: "TBS",
};
export function uqcOf(unit: string | null, hsn: string | null): string {
  if (hsn && /^99/.test(hsn.trim())) return "NA";
  return UQC[(unit ?? "").trim().toLowerCase().replace(/\.$/, "")] ?? "OTH";
}

/** Items of one invoice: its lines summed per rate. */
function itemsOf(lines: OutLine[]): Item[] {
  const by = new Map<number, Acc>();
  for (const l of lines) { const k = rateKey(l.rate); if (!by.has(k)) by.set(k, acc()); add(by.get(k)!, l, 1); }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([rt, a]) => ({ rt, ...out(a) }));
}

/** `docs` is Table 13 — `docSeries()` of the numbered documents, or the same figures summed in SQL. */
export function buildGstr1(lines: OutLine[], docs: DocSeries[], business: { gstin: string | null }): Gstr1 {
  const r: Gstr1 = { b2b: [], b2cl: [], b2cs: [], cdnr: [], cdnur: [], exp: [], nil: [], hsnB2b: [], hsnB2c: [], docs: [], issues: [] };
  if (!validGstin(business.gstin)) r.issues.push({ problem: business.gstin ? `The business GSTIN "${business.gstin}" is not a valid GSTIN — fix it in Settings › Business.` : "The business has no GSTIN — add it in Settings › Business (tax number)." });

  const byDoc = new Map<number, OutLine[]>();
  for (const l of lines) { if (!byDoc.has(l.docId)) byDoc.set(l.docId, []); byDoc.get(l.docId)!.push(l); }

  const b2cs = new Map<string, Acc & { splyTy: "INTRA" | "INTER"; pos: string | null; rt: number }>();
  const nil = new Map<NilRow["splyTy"], { nil: Decimal; expt: Decimal; ngsup: Decimal }>();
  const hsn = { b2b: new Map<string, Acc & { hsn: string; desc: string; uqc: string; qty: Decimal; rt: number }>(), b2c: new Map<string, Acc & { hsn: string; desc: string; uqc: string; qty: Decimal; rt: number }>() };
  const missingHsn = new Set<string>();
  const noState = new Set<number>();
  if (lines.some((l) => !l.ownState)) r.issues.push({ problem: "A location has no GST state code and the business GSTIN does not give one — set it in Settings › Locations, or intra / inter-state cannot be told apart." });

  for (const [docId, ls] of byDoc) {
    const h = ls[0]!;
    const p = partyOf(h);
    const sign: 1 | -1 = h.kind === "credit" ? -1 : 1;
    const placed = ls.map((l) => ({ l, ...placeOf(l, p.gstin) }));
    const inter = placed.some((x) => x.inter);
    const pos = p.exp ? "96" : inter ? (placed.find((x) => x.inter)!.pos) : h.ownState;
    if (inter && !pos && !p.exp && !noState.has(docId)) { noState.add(docId); r.issues.push({ docId, docNo: h.docNo, party: h.party, problem: "Inter-state, but the customer has no GST state code or GSTIN — place of supply unknown." }); }
    if (p.registered && !validGstin(p.gstin)) r.issues.push({ docId, docNo: h.docNo, party: h.party, problem: `Customer GSTIN "${p.gstin}" is not valid — the portal will reject this ${h.kind === "credit" ? "credit note" : "invoice"}.` });
    if (!p.registered && !p.exp && (h.gstType === "regular" || h.gstType === "composition" || p.sez)) r.issues.push({ docId, docNo: h.docNo, party: h.party, problem: `Customer is marked ${h.gstType} but has no GSTIN, so this is reported as a B2C supply.` });

    // Nil / exempt / non-GST lines go to Table 8, not to the invoice tables (exports and SEZ keep theirs).
    const isNil = (l: OutLine) => !p.exp && !p.sez && D(l.rate).lte(0);
    const taxed = ls.filter((l) => !isNil(l));
    for (const l of ls.filter(isNil)) {
      const k: NilRow["splyTy"] = `${placeOf(l, p.gstin).inter ? "INTR" : "INTRA"}${p.registered ? "B2B" : "B2C"}` as NilRow["splyTy"];
      if (!nil.has(k)) nil.set(k, { nil: D(0), expt: D(0), ngsup: D(0) });
      const n = nil.get(k)!; const v = D(l.taxable).mul(sign);
      if (isNonGst(l.category)) n.ngsup = n.ngsup.plus(v); else if (isExempt(l.category)) n.expt = n.expt.plus(v); else n.nil = n.nil.plus(v);
    }
    for (const l of taxed) {
      const tax = D(l.igst).plus(l.cgst).plus(l.sgst);
      if (!p.exp && !p.sez && D(l.rate).gt(0) && tax.abs().lt(0.001) && D(l.taxable).abs().gt(0.001)) r.issues.push({ docId, docNo: h.docNo, party: h.party, problem: `${l.product}: ${D(l.rate).toNumber()}% item billed without tax — check its tax category rules.` });
    }

    // HSN summary (Table 12): every line, nil-rated included; B2B tab for registered buyers, B2C for the rest.
    for (const l of ls) {
      const code = (l.hsn ?? "").trim();
      if (!code || code.length < 4) missingHsn.add(l.product);
      const uqc = uqcOf(l.unit, code);
      const rt = rateKey(l.rate);
      const tab = p.registered ? hsn.b2b : hsn.b2c;
      const k = `${code}|${uqc}|${rt}`;
      if (!tab.has(k)) tab.set(k, { ...acc(), hsn: code || "—", desc: l.product, uqc, qty: D(0), rt });
      const row = tab.get(k)!;
      add(row, l, sign);
      if (uqc !== "NA") row.qty = row.qty.plus(D(l.qty).mul(sign));
    }
    if (!taxed.length) continue;

    const items = itemsOf(taxed);
    const inv: Invoice = { docId, no: h.docNo, date: h.date, value: r2(D(h.docValue)), pos, party: h.party, gstin: p.gstin, invTyp: p.sez ? (items.some((i) => i.iamt) ? "SEWP" : "SEWOP") : "R", inter: inter || p.exp || p.sez, items };
    if (h.kind === "sale") {
      if (p.exp) r.exp.push({ ...inv, expTyp: items.some((i) => i.iamt) ? "WPAY" : "WOPAY" });
      else if (p.registered) r.b2b.push(inv);
      else if (inter && D(h.docValue).gt(B2CL_LIMIT)) r.b2cl.push(inv);
      else for (const l of taxed) b2csAdd(b2cs, l, inter ? "INTER" : "INTRA", pos, 1);
    } else {
      if (p.exp) r.cdnur.push({ ...inv, typ: items.some((i) => i.iamt) ? "EXPWP" : "EXPWOP" });
      else if (p.registered) r.cdnr.push(inv);
      else if (inter && D(h.parentValue ?? h.docValue).gt(B2CL_LIMIT)) r.cdnur.push({ ...inv, typ: "B2CL" });
      // A credit note on a B2CS sale is netted in B2CS (the portal has no separate table for it).
      else for (const l of taxed) b2csAdd(b2cs, l, inter ? "INTER" : "INTRA", pos, -1);
    }
  }

  r.b2cs = [...b2cs.values()].map((a) => ({ splyTy: a.splyTy, pos: a.pos, rt: a.rt, ...out(a) }))
    .filter((x) => x.txval || x.iamt || x.camt || x.samt || x.csamt)
    .sort((a, b) => (a.pos ?? "").localeCompare(b.pos ?? "") || a.rt - b.rt);
  for (const x of r.b2cs) if (x.txval < 0) r.issues.push({ problem: `B2CS ${x.pos ?? "?"} at ${x.rt}% is negative (credit notes exceed sales this period) — the portal may not accept a negative B2CS row; adjust it there.` });
  r.nil = (["INTRB2B", "INTRAB2B", "INTRB2C", "INTRAB2C"] as const).filter((k) => nil.has(k)).map((k) => { const n = nil.get(k)!; return { splyTy: k, nil: r2(n.nil), expt: r2(n.expt), ngsup: r2(n.ngsup) }; });
  const hsnRows = (m: typeof hsn.b2b) => [...m.values()].map((a) => ({ hsn: a.hsn, desc: a.desc, uqc: a.uqc, qty: a.qty.toDecimalPlaces(2).toNumber(), rt: a.rt, ...out(a) })).sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rt - b.rt);
  r.hsnB2b = hsnRows(hsn.b2b); r.hsnB2c = hsnRows(hsn.b2c);
  if (missingHsn.size) r.issues.push({ problem: `Items without an HSN / SAC code of at least 4 digits: ${[...missingHsn].slice(0, 12).join(", ")}${missingHsn.size > 12 ? ` and ${missingHsn.size - 12} more` : ""}. Table 12 needs one — add it on the product.` });
  r.docs = docs;
  for (const k of ["b2b", "b2cl", "cdnr", "cdnur", "exp"] as const) (r[k] as Invoice[]).sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no));
  return r;
}

function b2csAdd(m: Map<string, Acc & { splyTy: "INTRA" | "INTER"; pos: string | null; rt: number }>, l: OutLine, splyTy: "INTRA" | "INTER", pos: string | null, sign: 1 | -1) {
  const rt = rateKey(l.rate);
  const k = `${splyTy}|${pos}|${rt}`;
  if (!m.has(k)) m.set(k, { ...acc(), splyTy, pos, rt });
  add(m.get(k)!, l, sign);
}

/** Table 13: numbered documents grouped by series (the number without its running digits). */
export function docSeries(issued: IssuedDoc[]): DocSeries[] {
  const by = new Map<string, { nature: 1 | 5; prefix: string; min: [number, string]; max: [number, string]; total: number; cancelled: number }>();
  for (const d of issued) {
    const m = /^(.*?)(\d+)$/.exec(d.docNo.trim());
    const prefix = m ? m[1]! : d.docNo; const n = m ? Number(m[2]) : 0;
    const nature = d.kind === "credit" ? 5 : 1;
    const k = `${nature}|${prefix}`;
    const g = by.get(k) ?? { nature, prefix, min: [n, d.docNo], max: [n, d.docNo], total: 0, cancelled: 0 };
    if (n < g.min[0]) g.min = [n, d.docNo];
    if (n > g.max[0]) g.max = [n, d.docNo];
    g.total++; if (d.cancelled) g.cancelled++;
    by.set(k, g);
  }
  return [...by.values()].sort((a, b) => a.nature - b.nature || a.prefix.localeCompare(b.prefix))
    .map((g) => ({ nature: g.nature, label: g.nature === 1 ? "Invoices for outward supply" : "Credit note", from: g.min[1], to: g.max[1], total: g.total, cancelled: g.cancelled }));
}

// ---------------------------------------------------------------- the portal's JSON

/** Schema version written into the file; the portal reads the tables, this only labels the file. */
export const GSTR1_JSON_VERSION = "GST3.2.1";
const dmy = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
const det = (i: Item, inter: boolean) => inter ? { txval: i.txval, rt: i.rt, iamt: i.iamt, csamt: i.csamt } : { txval: i.txval, rt: i.rt, camt: i.camt, samt: i.samt, csamt: i.csamt };
const itms = (inv: Invoice) => inv.items.map((i, n) => ({ num: n + 1, itm_det: det(i, inv.inter) }));
function groupBy<T>(xs: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>(); for (const x of xs) { const k = key(x); if (!m.has(k)) m.set(k, []); m.get(k)!.push(x); } return m;
}

/** `fp` is the return period MMYYYY (a quarterly return uses its last month). */
export function gstr1Json(r: Gstr1, gstin: string, fp: string): Record<string, unknown> {
  const j: Record<string, unknown> = { gstin, fp, version: GSTR1_JSON_VERSION, hash: "hash" };
  if (r.b2b.length) j.b2b = [...groupBy(r.b2b, (i) => i.gstin!)].map(([ctin, inv]) => ({ ctin, inv: inv.map((i) => ({ inum: i.no, idt: dmy(i.date), val: i.value, pos: i.pos, rchrg: "N", inv_typ: i.invTyp, itms: itms(i) })) }));
  if (r.b2cl.length) j.b2cl = [...groupBy(r.b2cl, (i) => i.pos ?? "")].map(([pos, inv]) => ({ pos, inv: inv.map((i) => ({ inum: i.no, idt: dmy(i.date), val: i.value, itms: i.items.map((x, n) => ({ num: n + 1, itm_det: det(x, true) })) })) }));
  if (r.b2cs.length) j.b2cs = r.b2cs.map((x) => ({ sply_ty: x.splyTy, pos: x.pos, typ: "OE", ...(x.splyTy === "INTER" ? { txval: x.txval, rt: x.rt, iamt: x.iamt, csamt: x.csamt } : { txval: x.txval, rt: x.rt, camt: x.camt, samt: x.samt, csamt: x.csamt }) }));
  if (r.cdnr.length) j.cdnr = [...groupBy(r.cdnr, (i) => i.gstin!)].map(([ctin, nt]) => ({ ctin, nt: nt.map((i) => ({ ntty: "C", nt_num: i.no, nt_dt: dmy(i.date), val: i.value, pos: i.pos, rchrg: "N", inv_typ: i.invTyp, itms: itms(i) })) }));
  if (r.cdnur.length) j.cdnur = r.cdnur.map((i) => ({ typ: i.typ, ntty: "C", nt_num: i.no, nt_dt: dmy(i.date), val: i.value, ...(i.typ === "B2CL" ? { pos: i.pos } : {}), itms: i.items.map((x, n) => ({ num: n + 1, itm_det: det(x, true) })) }));
  if (r.exp.length) j.exp = [...groupBy(r.exp, (i) => i.expTyp)].map(([exp_typ, inv]) => ({ exp_typ, inv: inv.map((i) => ({ inum: i.no, idt: dmy(i.date), val: i.value, itms: i.items.map((x) => ({ txval: x.txval, rt: x.rt, iamt: x.iamt, csamt: x.csamt })) })) }));
  if (r.nil.length) j.nil = { inv: r.nil.map((n) => ({ sply_ty: n.splyTy, nil_amt: n.nil, expt_amt: n.expt, ngsup_amt: n.ngsup })) };
  const hsn = (rows: HsnRow[]) => rows.map((h, n) => ({ num: n + 1, hsn_sc: h.hsn, desc: h.desc.slice(0, 30), uqc: h.uqc, qty: h.qty, rt: h.rt, txval: h.txval, iamt: h.iamt, camt: h.camt, samt: h.samt, csamt: h.csamt }));
  if (r.hsnB2b.length || r.hsnB2c.length) j.hsn = { ...(r.hsnB2b.length ? { hsn_b2b: hsn(r.hsnB2b) } : {}), ...(r.hsnB2c.length ? { hsn_b2c: hsn(r.hsnB2c) } : {}) };
  if (r.docs.length) j.doc_issue = { doc_det: [...groupBy(r.docs, (d) => String(d.nature))].map(([n, ds]) => ({ doc_num: Number(n), docs: ds.map((d, i) => ({ num: i + 1, from: d.from, to: d.to, totnum: d.total, cancel: d.cancelled, net_issue: d.total - d.cancelled })) })) };
  return j;
}

// ---------------------------------------------------------------- GSTR-3B

export type Gstr3bRow = Amounts & { code: string; label: string; note?: string };
export type Gstr3bState = { pos: string; unregTxval: number; unregIamt: number; compTxval: number; compIamt: number };
export type Gstr3b = { rows: Gstr3bRow[]; states: Gstr3bState[] };

/**
 * The books' side of GSTR-3B. Input tax credit is what the purchase bills charged; the portal's GSTR-2B is the
 * authority, so the accountant compares 4(A)(5) with it before filing. Reverse charge is not recorded, so 3.1(d) is 0.
 */
export function buildGstr3b(outLines: OutLine[], inLines: InLine[], expenses: { tax: string }): Gstr3b {
  const a = { taxable: acc(), zero: acc(), nil: acc(), nongst: acc(), itc: acc(), inNilInter: D(0), inNilIntra: D(0), inNonGstInter: D(0), inNonGstIntra: D(0) };
  const states = new Map<string, { unregT: Decimal; unregI: Decimal; compT: Decimal; compI: Decimal }>();
  for (const l of outLines) {
    const p = partyOf(l); const sign: 1 | -1 = l.kind === "credit" ? -1 : 1;
    if (p.exp || p.sez) { add(a.zero, l, sign); continue; }
    if (isNonGst(l.category)) { add(a.nongst, l, sign); continue; }
    if (D(l.rate).lte(0)) { add(a.nil, l, sign); continue; }
    add(a.taxable, l, sign);
    const { inter, pos } = placeOf(l, p.gstin);
    if (inter && pos && (!p.registered || p.composition)) {
      const s = states.get(pos) ?? { unregT: D(0), unregI: D(0), compT: D(0), compI: D(0) };
      if (p.composition && p.registered) { s.compT = s.compT.plus(D(l.taxable).mul(sign)); s.compI = s.compI.plus(D(l.igst).mul(sign)); }
      else { s.unregT = s.unregT.plus(D(l.taxable).mul(sign)); s.unregI = s.unregI.plus(D(l.igst).mul(sign)); }
      states.set(pos, s);
    }
  }
  for (const l of inLines) {
    const sign: 1 | -1 = l.kind === "debit" ? -1 : 1;
    const theirs = stateCode(l.partyState);
    const inter = D(l.igst).abs().gt(0.001) || (!!theirs && !!l.ownState && theirs !== l.ownState);
    const v = D(l.taxable).mul(sign);
    if (isNonGst(l.category)) { if (inter) a.inNonGstInter = a.inNonGstInter.plus(v); else a.inNonGstIntra = a.inNonGstIntra.plus(v); continue; }
    if (D(l.rate).lte(0) || l.gstType === "composition") { if (inter) a.inNilInter = a.inNilInter.plus(v); else a.inNilIntra = a.inNilIntra.plus(v); continue; }
    add(a.itc, l, sign);
  }
  const z = { txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 };
  const taxable = out(a.taxable), zero = out(a.zero), itc = out(a.itc);
  const expTax = r2(D(expenses.tax));
  const rows: Gstr3bRow[] = [
    { code: "3.1(a)", label: "Outward taxable supplies (other than zero rated, nil rated and exempted)", ...taxable },
    { code: "3.1(b)", label: "Outward taxable supplies (zero rated: exports and SEZ)", ...zero, camt: 0, samt: 0 },
    { code: "3.1(c)", label: "Other outward supplies (nil rated, exempted)", ...z, txval: out(a.nil).txval },
    { code: "3.1(d)", label: "Inward supplies (liable to reverse charge)", ...z, note: "Reverse charge is not recorded in the app — enter any yourself." },
    { code: "3.1(e)", label: "Non-GST outward supplies", ...z, txval: out(a.nongst).txval },
    { code: "4(A)(5)", label: "ITC available — all other ITC (purchase bills, debit notes netted)", ...itc, txval: 0, note: "From the purchase bills; compare with GSTR-2B before claiming." },
    ...(expTax ? [{ code: "4(A)(5)", label: "ITC on expenses — tax recorded without a CGST / SGST / IGST split", ...z, note: `₹${expTax.toFixed(2)} of tax on expense entries; split it by head before adding it to 4(A)(5).` }] : []),
    { code: "5", label: "Inward exempt, nil rated and composition supplies — inter-state", ...z, txval: r2(a.inNilInter) },
    { code: "5", label: "Inward exempt, nil rated and composition supplies — intra-state", ...z, txval: r2(a.inNilIntra) },
    { code: "5", label: "Inward non-GST supplies — inter-state", ...z, txval: r2(a.inNonGstInter) },
    { code: "5", label: "Inward non-GST supplies — intra-state", ...z, txval: r2(a.inNonGstIntra) },
  ];
  const pay = { iamt: a.taxable.iamt.plus(a.zero.iamt), camt: a.taxable.camt, samt: a.taxable.samt, csamt: a.taxable.csamt.plus(a.zero.csamt) };
  rows.push(
    { code: "6.1", label: "Tax payable (3.1(a) + 3.1(b))", txval: 0, iamt: r2(pay.iamt), camt: r2(pay.camt), samt: r2(pay.samt), csamt: r2(pay.csamt) },
    { code: "6.1", label: "Less ITC (4(A)(5) from purchase bills)", txval: 0, iamt: itc.iamt, camt: itc.camt, samt: itc.samt, csamt: itc.csamt },
    { code: "6.1", label: "Balance before set-off (negative = credit left)", txval: 0, iamt: r2(pay.iamt.minus(a.itc.iamt)), camt: r2(pay.camt.minus(a.itc.camt)), samt: r2(pay.samt.minus(a.itc.samt)), csamt: r2(pay.csamt.minus(a.itc.csamt)), note: "The portal applies IGST credit across heads in its own order; pay what it shows." },
  );
  return {
    rows,
    states: [...states.entries()].sort((x, y) => x[0].localeCompare(y[0])).map(([pos, s]) => ({ pos, unregTxval: r2(s.unregT), unregIamt: r2(s.unregI), compTxval: r2(s.compT), compIamt: r2(s.compI) })),
  };
}
