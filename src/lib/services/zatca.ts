import "server-only";
import { and, desc, eq, isNull, or, sql, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { open, seal } from "@/lib/db/secret-box";
import { AppError } from "@/lib/errors";
import { taxWords } from "@/lib/tax-system";
import { validSaudiVat } from "@/lib/zatca/qr";
import { FIRST_PIH, VATEX, type VatCat, type ZatcaInvoice, type ZatcaLine, type ZatcaAddress } from "@/lib/zatca/ubl";
import { qrOfXml, signInvoice } from "@/lib/zatca/sign";
import { fitBill } from "@/lib/zatca/fit";
import { noteWho, signedFacts } from "@/lib/zatca/parent";
import { buildCsr, keyFromHex, keyToHex, newPrivateKey, readCertificate, type EgsInfo, type ZatcaEnv } from "@/lib/zatca/csr";
import { CLEARANCE_OFF, clearInvoice, complianceCheck, complianceCsid, productionCsid, renewProductionCsid, reportInvoice, sandboxVatProblem, type Csid, type FatooraResult } from "@/lib/zatca/api";
import { logEvent } from "@/lib/db/log";
import { PREFLIGHT_PREFIX } from "@/lib/zatca/preflight-text";
import { ZatcaRateLimited } from "@/lib/zatca/pace";
import { scheduleOfKind, sendAt, sendScheduleOf } from "@/lib/einv/send-schedule";
import type { Tx } from "./stock";

/**
 * ZATCA e-invoicing Phase 2 for a Saudi business (docs/modules/tax-and-invoice-templates.md §ZATCA).
 *   • Onboarding (Settings › ZATCA): a key and CSR for the EGS unit → compliance CSID with the portal's OTP → the
 *     compliance sample checks → production CSID. Secrets are sealed (secret-box).
 *   • Every final sale and sale return, inside its own transaction: the UBL XML is built, signed with the unit's
 *     certificate and chained (ICV + PIH, the unit row locked) — so the printed bill already carries the Phase 2 QR.
 *   • A `zatca_submit` job then reports it (simplified, B2C) or clears it (standard, B2B: a buyer with a Saudi VAT
 *     number), and keeps ZATCA's answer.
 * Phase 2 is on when the business is in Saudi Arabia on VAT, Settings › ZATCA › "Phase 2" is ticked and the unit is
 * active; otherwise bills keep the Phase 1 QR only.
 *   • Per shop (2026-11-28): a unit may belong to one shop (`zatca_units.location_id`); a bill signs on its own shop's
 *     unit, else on the business-wide one (location_id null). Each unit has its own counter and hash chain. A shop's
 *     national address (`locations.zatca_address`) goes on its CSR and invoices; an empty one falls back to the business's.
 */
export const ZATCA_JOB = "zatca_submit";

/**
 * A document this database made: origin_node is this node, the unlicensed placeholder "L", or empty (made before sync
 * existed). Only those are signed here — a bill synced in from another PC was signed on that PC (docs/36 §9).
 */
export const OWN_NODE_SQL = (col: SQL) => sql<boolean>`(coalesce(${col}, sync_node(), 'W') in (coalesce(sync_node(), 'W'), 'L'))`;

export type ZatcaSettings = {
  phase2: boolean;
  /** Commercial registration number (CRN) — the seller's other ID on every invoice. */
  crn: string; street: string; building: string; district: string; city: string; postalZone: string; additional: string;
  industry: string;
  /** SAR per one unit of the business currency, when it isn't SAR (docs/36 C6); "" = not set. */
  sarRate: string;
};
export function zatcaSettings(settings: unknown): ZatcaSettings {
  const z = ((settings as Record<string, unknown> | null)?.zatca ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof z[k] === "string" ? (z[k] as string) : "");
  return { phase2: z.phase2 === true, crn: str("crn"), street: str("street"), building: str("building"), district: str("district"), city: str("city"), postalZone: str("postalZone"), additional: str("additional"), industry: str("industry"), sarRate: str("sarRate") };
}

/** A national address as ZATCA wants it (seller address rules BR-KSA-37/66/67: 4-digit building, 5-digit postal code). */
export type ZatcaShopAddress = { street: string; building: string; district: string; city: string; postalZone: string; additional: string };
export function shopAddress(v: unknown): ZatcaShopAddress {
  const z = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const str = (k: string) => (typeof z[k] === "string" ? (z[k] as string).trim() : "");
  return { street: str("street"), building: str("building"), district: str("district"), city: str("city"), postalZone: str("postalZone"), additional: str("additional") };
}
export function addressProblems(a: ZatcaShopAddress): string[] {
  const out: string[] = [];
  if (!a.street) out.push("street"); if (!/^\d{4}$/.test(a.building)) out.push("building number (4 digits)");
  if (!a.district) out.push("district"); if (!a.city) out.push("city"); if (!/^\d{5}$/.test(a.postalZone)) out.push("postal code (5 digits)");
  return out;
}
/** The seller address of a shop's bills: the shop's own when it is complete, else the business's (Settings › ZATCA). */
export function sellerAddressFor(z: ZatcaSettings, shop: unknown): ZatcaShopAddress {
  const a = shopAddress(shop);
  return addressProblems(a).length ? { street: z.street, building: z.building, district: z.district, city: z.city, postalZone: z.postalZone, additional: z.additional } : a;
}

/** What is missing before a business (or one shop: pass its address) can sign. */
export function sellerProblems(b: { name: string; taxNumber1: string | null }, z: ZatcaSettings, address: ZatcaShopAddress = z): string[] {
  const out: string[] = [];
  if (!validSaudiVat(b.taxNumber1)) out.push("VAT number (15 digits, starting and ending with 3) in Settings › Business");
  out.push(...addressProblems(address));
  if (z.crn && !/^\d{10}$/.test(z.crn)) out.push("commercial registration number (10 digits)");
  return out;
}

/**
 * The company and branch a device signs as (`zatca_units.seller`, like aipos's per-branch ZATCA details): typed when the
 * device is set up, on its CSR and on every invoice it signs — so two branches can carry their own CR number, legal
 * name or even VAT number, and nothing changes when Settings › Business changes.
 */
export type UnitSeller = { name: string; vatNumber: string; crn: string; industry: string; address: ZatcaShopAddress };
export function unitSellerOf(v: unknown): UnitSeller | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const str = (k: string) => (typeof o[k] === "string" ? (o[k] as string).trim() : "");
  if (!str("name") || !str("vatNumber")) return null;
  return { name: str("name"), vatNumber: str("vatNumber"), crn: str("crn"), industry: str("industry"), address: shopAddress(o.address) };
}
/** What is wrong with a device's details before it can be set up (field → message, for the form). */
export function unitSellerProblems(v: UnitSeller): Record<string, string> {
  const out: Record<string, string> = {};
  if (!v.name) out.sellerName = "The legal name the VAT number is registered under";
  else if (v.name.length > 127) out.sellerName = "At most 127 characters";
  if (!validSaudiVat(v.vatNumber)) out.vatNumber = "15 digits, starting and ending with 3";
  if (v.crn && !/^\d{10}$/.test(v.crn)) out.crn = "10 digits";
  const a = v.address;
  if (!a.street) out.street = "Street";
  if (!/^\d{4}$/.test(a.building)) out.building = "4 digits";
  if (!a.district) out.district = "District";
  if (!a.city) out.city = "City";
  if (!/^\d{5}$/.test(a.postalZone)) out.postalZone = "5 digits";
  if (a.additional && !/^\d{4}$/.test(a.additional)) out.additional = "4 digits";
  return out;
}
/**
 * The seller of a device's bills: the device's own details when it was set up with them, else (a device set up before
 * 2026-12-07) the business's name and VAT number with the shop's / business's ZATCA address and CRN.
 */
export function sellerOfUnit(own: UnitSeller | null, b: { name: string; taxNumber1: string | null }, z: ZatcaSettings, shopAddr: unknown): UnitSeller {
  if (own) return own;
  return { name: b.name, vatNumber: (b.taxNumber1 ?? "").trim(), crn: z.crn, industry: z.industry, address: sellerAddressFor(z, shopAddr) };
}
const egsAddress = (a: ZatcaShopAddress) => [a.street, a.building, a.district, a.city, a.postalZone].filter(Boolean).join(", ");

const UNIT_CODE: Record<string, string> = { pcs: "PCE", pc: "PCE", nos: "PCE", kg: "KGM", g: "GRM", gm: "GRM", l: "LTR", ltr: "LTR", ml: "MLT", m: "MTR", cm: "CMT", box: "XBX", pack: "XPK", dozen: "DZN", hr: "HUR", hour: "HUR", day: "DAY" };
const unitCode = (u: string | null) => UNIT_CODE[(u ?? "").trim().toLowerCase()] ?? "PCE";

/** VAT category of a line from what is stored: its tax, the buyer, and a VATEX code named in its tax category. */
export function lineCategory(l: { unitTax: Decimal.Value; categoryName: string | null; buyerAbroad: boolean }): { cat: VatCat; code: string | null; reason: string | null } {
  const named = (l.categoryName ?? "").toUpperCase().match(/VATEX-SA-[A-Z0-9-]+/)?.[0] ?? null;
  if (new Decimal(l.unitTax).abs().gt(0.00001)) return { cat: "S", code: null, reason: null };
  if (named === "VATEX-SA-OOS" || /out of scope|not subject/i.test(l.categoryName ?? "")) return { cat: "O", code: "VATEX-SA-OOS", reason: VATEX["VATEX-SA-OOS"]! };
  if (/exempt/i.test(l.categoryName ?? "")) return { cat: "E", code: named, reason: named ? VATEX[named] ?? null : null };
  const code = named ?? (l.buyerAbroad ? "VATEX-SA-32" : null);
  return { cat: "Z", code, reason: code ? VATEX[code] ?? null : null };
}

/** ZATCA's buyer ID schemes (BR-KSA-14), in the order the customer form lists them. */
export const BUYER_ID_SCHEMES: Array<[string, string]> = [
  ["CRN", "CR number"], ["NAT", "National ID"], ["IQA", "Iqama"], ["PAS", "Passport"], ["GCC", "GCC ID"],
  ["MOM", "MOMRAH licence"], ["MLS", "MHRSD licence"], ["700", "700 number"], ["SAG", "MISA licence"], ["OTH", "Other ID"],
];
const SCHEMES = new Set(BUYER_ID_SCHEMES.map(([k]) => k));

export type BuyerFacts = { isDefault: boolean; entityType: string | null; taxNumber: string | null; gstType: string | null; buyerIdScheme: string | null; buyerId: string | null };
/**
 * Which invoice a customer gets (docs/36 C3, C4): a valid Saudi VAT number → standard (cleared); a customer abroad →
 * standard export; a business with another ID (CR…) but no VAT number → standard with that ID; anyone else →
 * simplified (reported). A unit set up for simplified only ("0100") issues simplified invoices whatever the buyer.
 */
export function buyerKind(c: BuyerFacts | null | undefined, unitTypes = "1100"): { kind: "standard" | "simplified"; export: boolean; vat: string | null; otherId: { scheme: string; value: string } | null } {
  const otherId = c && !c.isDefault && c.buyerIdScheme && SCHEMES.has(c.buyerIdScheme) && (c.buyerId ?? "").trim() ? { scheme: c.buyerIdScheme, value: c.buyerId!.trim() } : null;
  const vat = c && !c.isDefault && validSaudiVat(c.taxNumber) ? c.taxNumber!.trim() : null;
  const canStandard = unitTypes[0] === "1";
  if (!c || c.isDefault || !canStandard) return { kind: "simplified", export: false, vat, otherId };
  if (vat) return { kind: "standard", export: false, vat, otherId };
  if (c.gstType === "export") return { kind: "standard", export: true, vat: null, otherId };
  if (c.entityType === "business" && otherId) return { kind: "standard", export: false, vat: null, otherId };
  return { kind: "simplified", export: false, vat: null, otherId };
}

/** UNTDID 4461 payment means (BT-81, docs/36 C7) from the payment method that paid most of the bill; nothing paid = on credit (30). */
export function paymentMeansCode(m: { code: string | null; kind: string | null; isCash?: boolean | null } | null | undefined): string {
  if (!m) return "30";
  if (m.isCash || m.kind === "cash" || m.code === "cash") return "10";
  const k = m.kind ?? m.code ?? "";
  if (k === "card") return "48";
  if (k === "bank" || m.code === "bank_transfer") return "42";
  if (k === "cheque") return "20";
  if (k === "credit") return "30";
  return "1";
}

const fmt = (d: Date, tz: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}:${p.second}` };
};

/** What the bill a note corrects was signed as (credit / debit notes, advance refunds); null for a bill, or a bill ZATCA never had. */
async function signedParentOf(tx: Tx, d: { type: string; subType: string | null; parentId: number | null }) {
  const note = d.type === "sale_return" || (d.type === "sale" && d.subType === "debit") || (d.type === "advance" && d.subType === "refund");
  if (!note || !d.parentId) return null;
  const [p] = await tx.select({ xml: s.zatcaDocuments.xml }).from(s.zatcaDocuments).where(eq(s.zatcaDocuments.documentId, d.parentId));
  return signedFacts(p?.xml);
}

/** The ZATCA invoice of a final sale / sale return (pure read). */
export async function zatcaInvoiceOf(tx: Tx, businessId: number, documentId: number, chain: { icv: number; pih: string; unitTypes?: string; /** the signing device's own company / branch details */ seller?: UnitSeller | null }): Promise<ZatcaInvoice> {
  const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, businessId)));
  if (!d || !["sale", "sale_return", "advance"].includes(d.type)) throw new AppError("Only sales, sale returns and advance invoices go to ZATCA");
  const [b] = await tx.select({ name: s.businesses.name, taxNumber1: s.businesses.taxNumber1, settings: s.businesses.settings, timeZone: s.businesses.timeZone, currencyCode: s.businesses.currencyCode }).from(s.businesses).where(eq(s.businesses.id, businessId));
  const z = zatcaSettings(b!.settings);
  const [loc] = d.locationId ? await tx.select({ zatcaAddress: s.locations.zatcaAddress }).from(s.locations).where(eq(s.locations.id, d.locationId)) : [];
  const { c, addr } = await buyerOf(tx, d.contactId);
  // a credit / debit note is the kind its bill was signed as, to the same buyer IDs (docs/36 C10)
  const who = noteWho(buyerKind(c, chain.unitTypes), await signedParentOf(tx, d), chain.unitTypes);
  if (who.blocked) throw new AppError(`This note can't be signed: ${who.blocked}`);
  const abroad = who.kind === "standard" ? who.export : c?.gstType === "export";
  const kind = who.kind;
  const country = abroad ? await countryCode(tx, addr?.country) : "SA";
  const rows = await tx.execute<{ name: string; quantity: string; unit_price_exc: string; unit_tax: string; line_total: string; tax_rate: string; category: string | null; category_id: string | null; unit: string | null }>(sql`
    -- the item's Arabic name rides along ("Basmati Rice 5kg / أرز بسمتي") when the product has one and the line keeps the product's name
    select coalesce(nullif(dl.description, ''), p.name || case when v.name is not null and v.name <> 'DEFAULT' then ' - ' || v.name else '' end)
      || case when starts_with(lower(coalesce(nullif(btrim(dl.description), ''), p.name)), lower(p.name)) then coalesce(' / ' || nullif(btrim(p.name_ar), ''), '') else '' end as name,
           dl.quantity::text, dl.unit_price_exc::text, dl.unit_tax::text, dl.line_total::text, coalesce(dl.tax_rate, 0)::text as tax_rate, tc.name as category, dl.tax_category_id::text as category_id, u.short_name as unit
      from document_lines dl join products p on p.id = dl.product_id left join variations v on v.id = dl.variation_id
      left join tax_categories tc on tc.id = dl.tax_category_id left join units u on u.id = coalesce(dl.unit_id, p.unit_id)
     where dl.document_id = ${documentId} order by dl.line_no`);
  // What the buyer pays, fitted to ZATCA's arithmetic (zatca/fit.ts): each line's VAT-inclusive total less its share of
  // the bill discount, shipping and other charges in the category of the main supply, round-off as payable rounding.
  const sub = new Decimal(d.subtotal);
  const factor = sub.gt(0) ? Decimal.max(Decimal.min(sub.minus(d.discountAmount).div(sub), 1), 0) : new Decimal(1);
  const cats = rows.map((r) => lineCategory({ unitTax: r.unit_tax, categoryName: r.category, buyerAbroad: abroad }));
  const charges = [
    { reason: "Shipping", reasonCode: "SAA", inc: d.shippingCharges },
    ...((d.otherCharges ?? []) as Array<{ label?: string; amount?: string | number }>).map((c) => ({ reason: c.label || "Other charges", inc: c.amount ?? 0 })),
  ];
  // the principal supply is picked as the bill picks it (computeTotals: a taxed rate, or each untaxed category alone)
  const supply = (r: (typeof rows)[number]) => (new Decimal(r.unit_tax).gt(0) ? new Decimal(r.tax_rate).toFixed(2) : `0|${r.category_id ?? ""}`);
  const fit = fitBill(rows.map((r, i) => ({ inc: new Decimal(r.line_total).times(factor), cat: cats[i]!.cat, rate: cats[i]!.cat === "S" ? r.tax_rate : 0, code: cats[i]!.code, reason: cats[i]!.reason, supply: supply(r) })), charges);
  const lines: ZatcaLine[] = rows.map((r, i) => {
    const k = cats[i]!;
    return { name: r.name, quantity: r.quantity, unitCode: unitCode(r.unit), price: new Decimal(r.unit_price_exc).times(factor), net: fit.nets[i], cat: k.cat, rate: k.cat === "S" ? r.tax_rate : 0, exemptionCode: k.code, exemptionReason: k.reason };
  });
  const when = fmt(d.docDate, b!.timeZone || "Asia/Riyadh");
  const debit = d.type === "sale" && d.subType === "debit";
  // docs/36 Phase B2: an advance invoice is 386; giving an advance back is a credit note (381) against it
  const advance = d.type === "advance" && d.subType !== "refund", advanceRefund = d.type === "advance" && d.subType === "refund";
  let billingRef: ZatcaInvoice["billingRef"] = null;
  if ((d.type === "sale_return" || debit || advanceRefund) && d.parentId) {
    const [p] = await tx.select({ docNo: s.documents.docNo, docDate: s.documents.docDate }).from(s.documents).where(eq(s.documents.id, d.parentId));
    if (p) billingRef = { id: p.docNo ?? String(d.parentId), issueDate: fmt(p.docDate, b!.timeZone || "Asia/Riyadh").date };
  }
  // KSA-5 on a credit / debit note is the original supply date (ZATCA data dictionary): the bill's date, not the note's
  const supplyDate = billingRef?.issueDate ?? when.date;
  // the device's own company / branch details (set up with them), else the business and the shop's address
  const me = sellerOfUnit(chain.seller ?? null, b!, z, loc?.zatcaAddress);
  const a = me.address;
  // a 4-digit "additional" is the national address's additional number (PlotIdentification); anything else is address line 2
  const plot = /^\d{4}$/.test(a.additional) ? a.additional : undefined;
  const address: ZatcaAddress = { street: a.street, building: a.building, district: a.district, city: a.city, postalZone: a.postalZone, additional: plot ? undefined : a.additional || undefined, plot };
  return {
    kind, type: d.type === "sale_return" || advanceRefund ? "credit" : debit ? "debit" : advance ? "advance" : "invoice",
    id: d.docNo ?? `D${d.id}`, uuid: crypto.randomUUID(), issueDate: when.date, issueTime: when.time,
    currency: b!.currencyCode || "SAR", icv: chain.icv, pih: chain.pih, billingRef,
    reason: d.type === "sale_return" ? (d.notes || "Return of goods") : debit ? (d.notes || "Price correction") : advanceRefund ? (d.notes || "Advance given back") : null,
    seller: { name: me.name, vatNumber: me.vatNumber, crn: me.crn || null, address },
    buyer: c && !c.isDefault ? {
      name: c.name, vatNumber: who.vat, otherId: who.otherId,
      // the customer's national address as saved (the pre-flight check stops a B2B bill without one — docs/36 C2)
      address: addr ? buyerAddress(addr, country) : null,
    } : null,
    deliveryDate: kind === "standard" ? supplyDate : null,
    export: who.export,
    sarRate: (b!.currencyCode || "SAR") !== "SAR" && Number(z.sarRate) > 0 ? z.sarRate : null,
    paymentCode: await paymentCodeOf(tx, documentId),
    lines,
    charges: fit.charges,
    ...(await prepaidOf(tx, d, b!.timeZone || "Asia/Riyadh", abroad)),
  };
}

/**
 * docs/36 Phase B2: the advance invoices a bill deducts — the part of each advance's money set against this bill (the
 * wallet, an order's deposit), split into taxable and VAT at the advance's rate (KSA-31 / KSA-32, BR-KSA-79). The bill
 * keeps its own totals; PayableAmount = what is left after them (rounding to the bill's total as PayableRoundingAmount).
 */
async function prepaidOf(tx: Tx, d: typeof s.documents.$inferSelect, tz: string, abroad: boolean): Promise<Pick<ZatcaInvoice, "prepaid" | "payable">> {
  if (d.type !== "sale" || d.subType === "debit") return { payable: d.grandTotal };
  const rows = await tx.execute<{ doc_no: string | null; doc_id: number; doc_date: string; used: string; unit_tax: string; tax_rate: string; category: string | null; uuid: string | null }>(sql`
    -- never more than the advance invoice still holds: its total, less credit notes and what bills before this one deducted
    select a.doc_no, a.id::int as doc_id, a.doc_date::text,
           greatest(0, least(sum(pa.amount), min(a.grand_total)
             - coalesce((select sum(r.grand_total) from documents r where r.parent_id = a.id and r.type = 'advance' and r.sub_type = 'refund' and r.status = 'final'), 0)
             - coalesce((select sum(x.amount) from payment_allocations x join payments xp on xp.id = x.payment_id join documents xd on xd.id = x.document_id
                          where xp.advance_doc_id = a.id and xd.id <> ${d.id} and xd.id < ${d.id} and xd.type = 'sale' and xd.status = 'final'), 0)))::text as used, min(al.unit_tax)::text as unit_tax, coalesce(min(al.tax_rate), 0)::text as tax_rate,
           min(tc.name) as category, min(z.uuid::text) as uuid
      from payment_allocations pa join payments p on p.id = pa.payment_id
      join documents a on a.id = p.advance_doc_id and a.type = 'advance' and a.status = 'final'
      join document_lines al on al.document_id = a.id and al.line_no = 1
      left join tax_categories tc on tc.id = al.tax_category_id
      left join zatca_documents z on z.document_id = a.id
     where pa.document_id = ${d.id}
     group by a.id order by a.doc_date, a.id`);
  if (!rows.length) return { payable: d.grandTotal };
  const prepaid = rows.filter((r) => new Decimal(r.used).gt(0.004)).map((r) => {
    const k = lineCategory({ unitTax: r.unit_tax, categoryName: r.category, buyerAbroad: abroad });
    const rate = k.cat === "S" ? new Decimal(r.tax_rate) : new Decimal(0);
    const taxable = new Decimal(r.used).div(rate.div(100).plus(1)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const tax = taxable.times(rate).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const when = fmt(new Date(r.doc_date), tz);
    return { id: r.doc_no ?? `D${r.doc_id}`, uuid: r.uuid, issueDate: when.date, issueTime: when.time, taxable, tax, cat: k.cat, rate, code: k.code, exemptionReason: k.reason };
  });
  const less = prepaid.reduce((a, p) => a.plus(p.taxable).plus(p.tax), new Decimal(0));
  return { prepaid, payable: new Decimal(d.grandTotal).minus(less).toFixed(2) };
}

type AddrRow = typeof s.contactAddresses.$inferSelect;
async function buyerOf(tx: Tx, contactId: number | null) {
  if (!contactId) return { c: null, addr: null };
  const [c] = await tx.select({ name: s.contacts.displayName, taxNumber: s.contacts.taxNumber, gstType: s.contacts.gstType, isDefault: s.contacts.isDefault, entityType: s.contacts.entityType, buyerIdScheme: s.contacts.buyerIdScheme, buyerId: s.contacts.buyerId }).from(s.contacts).where(eq(s.contacts.id, contactId));
  const [addr] = await tx.select().from(s.contactAddresses).where(eq(s.contactAddresses.contactId, contactId)).orderBy(desc(s.contactAddresses.isDefaultBilling), s.contactAddresses.id).limit(1);
  return { c: c ?? null, addr: (addr ?? null) as AddrRow | null };
}

/** A national address from a customer's address row (street, building number, district, city, postal code, additional number). */
function buyerAddress(a: AddrRow, country: string): ZatcaAddress {
  return { street: (a.line1 ?? "").trim(), additional: (a.line2 ?? "").trim() || undefined, building: (a.buildingNo ?? "").trim(), plot: (a.additionalNo ?? "").trim() || undefined,
    district: (a.district ?? "").trim(), city: (a.city ?? "").trim(), postalZone: (a.zipCode ?? "").trim(), country };
}

/** ISO 3166 two-letter code of a customer's country (saved as a code or a name); "" when unknown. */
async function countryCode(tx: Tx, v: string | null | undefined): Promise<string> {
  const t = (v ?? "").trim();
  if (/^[A-Za-z]{2}$/.test(t)) return t.toUpperCase();
  if (!t) return "";
  const [r] = await tx.select({ code: s.countries.code }).from(s.countries).where(sql`lower(${s.countries.name}) = lower(${t})`).limit(1);
  return r?.code ?? "";
}

async function paymentCodeOf(tx: Tx, documentId: number) {
  const [m] = await tx.execute<{ code: string | null; kind: string | null; is_cash: boolean | null }>(sql`
    select pm.code, pm.kind, pm.is_cash from payment_allocations pa join payments p on p.id = pa.payment_id join payment_methods pm on pm.id = p.payment_method_id
     where pa.document_id = ${documentId} and p.deleted_at is null group by 1, 2, 3 order by sum(pa.amount) desc limit 1`);
  return paymentMeansCode(m ? { code: m.code, kind: m.kind, isCash: m.is_cash } : null);
}

/**
 * What ZATCA would reject in this bill, found before it is saved (docs/36 C2, C6, C8, L2): a B2B buyer's national
 * address, a buyer abroad's country, the national ID private education / healthcare to a citizen needs, a rate to SAR.
 * Empty when Phase 2 isn't signing this shop's bills.
 */
export async function zatcaPreflight(tx: Tx, businessId: number, documentId: number): Promise<{ customer: string | null; contactId: number | null; problems: string[] }> {
  const [d] = await tx.select({ contactId: s.documents.contactId, locationId: s.documents.locationId, type: s.documents.type, subType: s.documents.subType, parentId: s.documents.parentId }).from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, businessId)));
  if (!d) return { customer: null, contactId: null, problems: [] };
  const [unit] = await tx.select({ invoiceTypes: s.zatcaUnits.invoiceTypes }).from(s.zatcaUnits)
    .where(and(eq(s.zatcaUnits.businessId, businessId), eq(s.zatcaUnits.status, "active"), d.locationId == null ? isNull(s.zatcaUnits.locationId) : or(eq(s.zatcaUnits.locationId, d.locationId), isNull(s.zatcaUnits.locationId))))
    .orderBy(sql`${s.zatcaUnits.locationId} is null`, desc(s.zatcaUnits.id)).limit(1);
  if (!unit) return { customer: null, contactId: null, problems: [] };
  const { c, addr } = await buyerOf(tx, d.contactId);
  const parent = await signedParentOf(tx, d);
  const who = noteWho(buyerKind(c, unit.invoiceTypes), parent, unit.invoiceTypes);
  const problems: string[] = [];
  if (who.blocked) return { customer: c && !c.isDefault ? c.name : null, contactId: c && !c.isDefault ? d.contactId : null, problems: [who.blocked] };
  if (who.kind === "standard" && !who.export) {
    const a = addr ? buyerAddress(addr, "SA") : null;
    problems.push(...(a ? addressProblems({ street: a.street, building: a.building, district: a.district, city: a.city, postalZone: a.postalZone, additional: "" }) : ["street", "building number (4 digits)", "district", "city", "postal code (5 digits)"]));
    if (a?.plot && !/^\d{4}$/.test(a.plot)) problems.push("additional number (4 digits)");
  }
  if (who.export) { const cc = await countryCode(tx, addr?.country); if (!cc || cc === "SA") problems.push("country (the customer is marked abroad)"); }
  // BR-KSA-81: a B2B invoice with no buyer VAT number carries the buyer's other ID — for a buyer abroad, e.g. their licence as "Other ID"
  if (who.kind === "standard" && !who.vat && !who.otherId) problems.push("the customer's other ID (CR number, licence or \"Other ID\")");
  const edu = await tx.execute<{ n: number }>(sql`select count(*)::int as n from document_lines dl left join tax_categories tc on tc.id = dl.tax_category_id
    where dl.document_id = ${documentId} and upper(coalesce(tc.name, '')) ~ 'VATEX-SA-(EDU|HEA)'`);
  if ((edu[0]?.n ?? 0) > 0 && !(c && !c.isDefault && c.buyerIdScheme === "NAT" && (c.buyerId ?? "").trim())) problems.push("national ID (private education / healthcare to a citizen)");
  const [b] = await tx.select({ currencyCode: s.businesses.currencyCode, settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, businessId));
  if ((b?.currencyCode || "SAR") !== "SAR" && !(Number(zatcaSettings(b?.settings).sarRate) > 0)) problems.push(`rate to SAR for ${b!.currencyCode} (Settings › ZATCA › Seller details)`);
  return { customer: c && !c.isDefault ? c.name : null, contactId: c && !c.isDefault ? d.contactId : null, problems };
}


/** Stop the save when ZATCA would reject the bill (inside the sale / return transaction, before it is signed). */
export async function assertZatcaReady(tx: Tx, businessId: number, documentId: number) {
  const p = await zatcaPreflight(tx, businessId, documentId);
  if (!p.problems.length) return;
  const who = p.customer ? `${p.customer} gets a B2B tax invoice, and ZATCA will reject it without` : "ZATCA will reject this bill without";
  // code ZATCA: the POS / sale screen show "Fill in customer details" (docs/mockups/zatca-phase-a.html §2)
  throw new AppError(`${PREFLIGHT_PREFIX} — ${who}: ${p.problems.join(", ")}.`, undefined, "ZATCA");
}

/** Phase 2 is on for this business (Saudi VAT, ticked in Settings › ZATCA). The unit is checked when signing. */
export function zatcaPhase2On(b: { countryId?: number | null; settings?: unknown } | null | undefined) {
  return !!b && taxWords(b).zatca && zatcaSettings(b.settings).phase2;
}

/**
 * The active unit that signs for a shop: its own, else the business-wide one. Locked, so one shop's bills chain in
 * order while other shops sign on their own units at the same time.
 */
export async function unitForShop(tx: Tx, businessId: number, locationId: number | null) {
  const [unit] = await tx.select().from(s.zatcaUnits)
    .where(and(eq(s.zatcaUnits.businessId, businessId), eq(s.zatcaUnits.status, "active"), isNull(s.zatcaUnits.node),
      locationId == null ? isNull(s.zatcaUnits.locationId) : or(eq(s.zatcaUnits.locationId, locationId), isNull(s.zatcaUnits.locationId))))
    .orderBy(sql`${s.zatcaUnits.locationId} is null`, desc(s.zatcaUnits.id)).limit(1).for("update");
  return unit ?? null;
}

/** When a bill of this kind signed now is sent: null = straight away (Settings › ZATCA › When bills are sent). */
async function zatcaSendAt(tx: Tx, businessId: number, kind: "standard" | "simplified", now = new Date()) {
  const [b] = await tx.select({ settings: s.businesses.settings, timeZone: s.businesses.timeZone }).from(s.businesses).where(eq(s.businesses.id, businessId));
  return b ? sendAt(scheduleOfKind(sendScheduleOf(b.settings, "zatca"), kind), b.timeZone, now) : null;
}

/**
 * Sign a final sale / sale return into the unit's chain, inside the document's transaction, and queue its submission.
 * Never fails the bill: a problem (no active unit, bad seller details) is written to the unit and the audit log, and
 * Settings › ZATCA shows it — the bill can be signed later with "Sign missing bills".
 */
export async function zatcaSignTx(tx: Tx, businessId: number, documentId: number, userId?: number): Promise<{ qr: string } | null> {
  const [doc] = await tx.select({ locationId: s.documents.locationId, own: OWN_NODE_SQL(sql.raw(`"documents"."origin_node"`)) }).from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, businessId)));
  // a bill made on another PC (or on the website, seen from a PC) is signed where it was made — never twice (docs/36 §9)
  if (doc && !doc.own) return null;
  const unit = await unitForShop(tx, businessId, doc?.locationId ?? null);
  if (!unit || !unit.certificate) return null;
  const [done] = await tx.select({ qr: s.zatcaDocuments.qr }).from(s.zatcaDocuments).where(eq(s.zatcaDocuments.documentId, documentId));
  if (done) return done;
  try {
    return await (tx as unknown as { transaction: <T>(f: (sp: Tx) => Promise<T>) => Promise<T> }).transaction(async (sp) => {
      const key = keyFromHex(await open(unit.privateKey));
      const inv = await zatcaInvoiceOf(sp, businessId, documentId, { icv: unit.icv + 1, pih: unit.lastHash ?? FIRST_PIH, unitTypes: unit.invoiceTypes, seller: unitSellerOf(unit.seller) });
      const signed = signInvoice(inv, key, unit.certificate!, new Date());
      await sp.insert(s.zatcaDocuments).values({ documentId, businessId, unitId: unit.id, kind: inv.kind, docType: inv.type, uuid: inv.uuid, icv: inv.icv, pih: inv.pih, hash: signed.hash, qr: signed.qr, xml: signed.xml });
      await sp.update(s.zatcaUnits).set({ icv: inv.icv, lastHash: signed.hash, lastError: null, updatedAt: new Date() }).where(eq(s.zatcaUnits.id, unit.id));
      // a bill that deducted advances keeps what it deducted (the VAT return takes it off the output VAT: that VAT was due on the advance)
      if (inv.prepaid?.length) {
        const kept = inv.prepaid.map((p) => ({ id: p.id, taxable: new Decimal(p.taxable).toFixed(2), tax: new Decimal(p.tax).toFixed(2), rate: new Decimal(p.rate).toFixed(4), cat: p.cat }));
        await sp.update(s.documents).set({ meta: sql`coalesce(${s.documents.meta}, '{}'::jsonb) || ${JSON.stringify({ zatcaPrepaid: kept })}::jsonb` }).where(eq(s.documents.id, documentId));
      }
      // each kind waits for the business's send times when it has them (docs/36 §7); B2B goes now unless the business chose
      // otherwise — the buyer can't have a B2B invoice until ZATCA clears it
      const runAfter = await zatcaSendAt(sp, businessId, inv.kind);
      await sp.insert(s.jobs).values({ kind: ZATCA_JOB, class: "light", payload: { documentId }, businessId, priority: inv.kind === "standard" ? 1 : 3, maxAttempts: 10, idempotencyKey: `zatca:${documentId}`, ...(runAfter ? { runAfter } : {}) }).onConflictDoNothing();
      return { qr: signed.qr };
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await tx.update(s.zatcaUnits).set({ lastError: `Bill ${documentId} not signed: ${msg}`.slice(0, 500), updatedAt: new Date() }).where(eq(s.zatcaUnits.id, unit.id));
    await logEvent(tx, { businessId, userId, entity: "zatca", entityId: documentId, action: "sign_failed", changes: { error: msg } });
    return null;
  }
}

/**
 * What a signed bill prints (docs/modules/tax-and-invoice-templates.md §ZATCA › Printing): a simplified invoice its own
 * QR straight away; a standard (B2B) invoice is valid only once ZATCA has cleared it, so it prints ZATCA's QR from the
 * cleared XML and, until then, the Phase 1 QR (`phase1`: the caller builds it) and a line saying it awaits clearance.
 * A rejected one prints no QR.
 */
export function zatcaPrintable(z: { kind: string; qr: string; clearedXml: string | null; status: string } | null | undefined): { qr: string | null; pending: string | null; phase1?: true } | null {
  if (!z) return null;
  if (z.kind !== "standard") return { qr: z.qr, pending: null };
  if (z.clearedXml) return { qr: qrOfXml(z.clearedXml) ?? z.qr, pending: null };
  // cleared, but ZATCA's copy didn't come back (it answered 409 "already cleared" to a second send): the bill is
  // cleared, so it prints its own signed QR rather than waiting for a copy that will never come
  if (z.status === "cleared") return { qr: z.qr, pending: null };
  // clearance switched off by ZATCA (303): the standard invoice was reported, and its own QR is the valid one
  if (z.status === "reported" || z.status === "warning") return { qr: z.qr, pending: null };
  if (z.status === "rejected") return { qr: null, pending: "Rejected by ZATCA — not a valid tax invoice" };
  // waiting for clearance (offline, queued): the Phase 1 QR prints until ZATCA's QR replaces it (asked 2026-12-05)
  return { qr: null, pending: "Awaiting ZATCA clearance — Phase 1 QR until cleared", phase1: true };
}

/** A bill ZATCA already has can't be changed or cancelled — it is corrected with a credit note (a return). */
export async function assertNotWithZatca(tx: Tx, documentId: number) {
  const [z] = await tx.select({ status: s.zatcaDocuments.status }).from(s.zatcaDocuments).where(eq(s.zatcaDocuments.documentId, documentId));
  if (z) throw new AppError("This bill is signed for ZATCA, so it can't be edited or cancelled — make a return (credit note) for it and bill again.");
  // India: a bill with a live IRN is fixed too — cancel the IRN on the portal first (within 24 h), or make a credit note
  const [d] = await tx.select({ irn: sql<string | null>`${s.documents.meta}->'einvoice'->>'status'`, ewb: sql<string | null>`${s.documents.meta}->'einvoice'->>'ewbNo'`, asp: sql<string | null>`${s.documents.meta}->'pintAe'->>'status'` }).from(s.documents).where(eq(s.documents.id, documentId));
  // UAE: a bill the ASP already has (sent / delivered) is corrected with a credit note too
  if (d?.asp === "sent" || d?.asp === "delivered") throw new AppError("This bill was sent to your ASP as a UAE e-invoice, so it can't be edited or cancelled — make a return (credit note) for it.");
  if (d?.irn === "generated") throw new AppError("This bill has an IRN (GST e-invoice), so it can't be edited or cancelled — cancel the IRN first (within 24 hours) or make a credit note.");
  // India: a live e-way bill travels with the goods — cancel it on the portal first (within 24 h), then here
  if (d?.ewb) throw new AppError(`This bill has an e-way bill (${d.ewb}), so it can't be edited or cancelled — cancel the e-way bill first (within 24 hours) or make a credit note.`);
}

type JobRow = typeof s.jobs.$inferSelect;
const unseal = async (v: string | null) => (v ? open(v) : "");

/** The `zatca_submit` job: report (simplified) or clear (standard) one signed bill; network trouble retries. */
export async function zatcaSubmitJob(job: JobRow): Promise<{ done: true; result?: unknown } | { done: false; progress: Record<string, unknown> }> {
  const raw = job as unknown as Record<string, unknown>;
  const documentId = Number((job.payload as { documentId?: number } | null)?.documentId);
  const attempts = Number(raw.attempts ?? 1), max = Number(raw.maxAttempts ?? raw.max_attempts ?? 10);
  const r = await zatcaSubmitOne(documentId);
  // 429: too many calls at once — the runner also holds back the rest of its ZATCA jobs this run (zatca/pace.ts)
  if (r.retry && attempts < max) throw (r.result as { http?: number }).http === 429 ? new ZatcaRateLimited(r.message) : new Error(r.message);
  // out of quick tries and still worth sending (ZATCA down overnight, a certificate being renewed): never give up on a
  // signed bill — it is tried again every hour until ZATCA takes it (it has to be reported within 24 hours)
  if (r.retry) {
    await (await getDb()).execute(sql`update jobs set run_after = now() + interval '1 hour', attempts = greatest(max_attempts - 1, 0), last_error = ${r.message} where id = ${job.id}`);
    return { done: false, progress: { waiting: r.message } };
  }
  return { done: true, result: r.result };
}

/** 401 / 403 from ZATCA: the device's certificate (CSID) is refused — expired or revoked. Nothing is wrong with the bill. */
const AUTH_REFUSED = new Set([401, 403]);

/**
 * Send one signed bill to ZATCA now (the job above, and "Send now" in Settings › ZATCA › Bills). `retry`: it failed
 * for a reason worth trying again (network, ZATCA down, rate limit).
 */
export async function zatcaSubmitOne(documentId: number, businessId?: number): Promise<{ retry: boolean; message: string; result: unknown }> {
  const db = (await getDb()) as unknown as Tx;
  const [z] = await db.select().from(s.zatcaDocuments).where(and(eq(s.zatcaDocuments.documentId, documentId), ...(businessId ? [eq(s.zatcaDocuments.businessId, businessId)] : [])));
  if (!z) return { retry: false, message: "not signed", result: { skipped: "not signed" } };
  if (["reported", "cleared", "warning"].includes(z.status)) return { retry: false, message: z.status, result: { skipped: z.status } };
  const [unit] = await db.select().from(s.zatcaUnits).where(eq(s.zatcaUnits.id, z.unitId));
  if (!unit?.productionToken) return { retry: false, message: "unit has no production CSID", result: { error: "unit has no production CSID" } };
  const csid: Csid = { token: unit.productionToken, secret: await unseal(unit.productionSecret) };
  const env = unit.env as ZatcaEnv;
  let mode = z.kind === "standard" ? "clearance" : "reporting";
  let r = z.kind === "standard" ? await clearInvoice(env, csid, z.xml, z.hash, z.uuid) : await reportInvoice(env, csid, z.xml, z.hash, z.uuid);
  if (z.kind === "standard" && r.http === CLEARANCE_OFF) {
    // ZATCA has switched clearance off: the standard invoice is reported instead (docs/36 C5)
    await recordAttempt(db, z, mode, r, "clearance off");
    mode = "reporting (clearance off)";
    r = await reportInvoice(env, csid, z.xml, z.hash, z.uuid);
  }
  const accepted = r.ok || r.http === 409; // 409: ZATCA already has it
  // a refused certificate is the device's problem, not the bill's: the bill waits (pending) and is sent again once the
  // certificate is renewed; the unit shows why (Settings › ZATCA, dashboard)
  const authRefused = !accepted && AUTH_REFUSED.has(r.http);
  if (authRefused) await db.update(s.zatcaUnits).set({ lastError: `ZATCA refused this device's certificate (HTTP ${r.http}) — renew it in Settings › ZATCA. Bills wait and are sent once it is renewed.`, updatedAt: new Date() }).where(eq(s.zatcaUnits.id, unit.id));
  const retry = r.retry || authRefused;
  const status = accepted ? (r.warnings.length ? "warning" : mode === "clearance" ? "cleared" : "reported") : retry ? "pending" : "rejected";
  // a cleared standard invoice is ZATCA's: its XML (with ZATCA's stamp and QR) is the invoice the buyer gets
  const clearedXml = r.clearedInvoice ? new TextDecoder().decode(Uint8Array.from(atob(r.clearedInvoice), (ch) => ch.charCodeAt(0))) : null;
  const clearedQr = clearedXml ? qrOfXml(clearedXml) : null;
  await db.update(s.zatcaDocuments).set({
    status, attempts: z.attempts + 1, http: r.http, warnings: r.warnings, errors: r.errors, submittedAt: new Date(), updatedAt: new Date(),
    ...(clearedXml ? { clearedXml } : {}), ...(clearedQr ? { qr: clearedQr } : {}),
    // a PC's bill sent from the website: the answer goes back to that PC on its next sync (services/zatca-remote.ts)
    ...(z.node ? { cloudChangedAt: new Date() } : {}),
  }).where(eq(s.zatcaDocuments.documentId, documentId));
  await recordAttempt(db, z, mode, r, status);
  return { retry: !accepted && retry, message: `ZATCA ${r.http || "unreachable"}: ${r.errors.join("; ") || r.status}`, result: { status, http: r.http } };
}

async function recordAttempt(db: Tx, z: { businessId: number; documentId: number; uuid: string }, mode: string, r: FatooraResult, status: string) {
  await db.insert(s.zatcaAttempts).values({ businessId: z.businessId, documentId: z.documentId, uuid: z.uuid, mode, http: r.http, status, ms: r.ms, warnings: r.warnings, errors: r.errors });
}

/**
 * "Fix and sign again" (docs/36 C1): a bill ZATCA rejected is signed again, after its details were corrected, as a new
 * entry in its shop's device chain (new UUID and counter); the rejected version is kept in zatca_versions (it stays in
 * the chain) and the new one is sent at once.
 */
export async function zatcaResign(businessId: number, documentId: number, userId: number) {
  const db = await getDb();
  const signed = await db.transaction(async (t) => {
    const tx = t as unknown as Tx;
    const [z] = await tx.select().from(s.zatcaDocuments).where(and(eq(s.zatcaDocuments.documentId, documentId), eq(s.zatcaDocuments.businessId, businessId))).for("update");
    if (!z) throw new AppError("This bill isn't signed for ZATCA — use \"Sign unsigned bills\".");
    if (z.node) throw new AppError(`This bill was signed on PC ${z.node} — fix it and sign it again on that PC.`);
    if (z.status !== "rejected") throw new AppError("Only a bill ZATCA rejected is signed again.");
    await assertZatcaReady(tx, businessId, documentId);
    await tx.insert(s.zatcaVersions).values({ businessId, documentId, unitId: z.unitId, kind: z.kind, docType: z.docType, uuid: z.uuid, icv: z.icv, pih: z.pih, hash: z.hash, xml: z.xml, status: z.status, http: z.http, errors: z.errors, warnings: z.warnings, signedAt: z.createdAt });
    await tx.delete(s.zatcaDocuments).where(eq(s.zatcaDocuments.documentId, documentId));
    await tx.execute(sql`delete from jobs where idempotency_key = ${`zatca:${documentId}`} and status in ('done', 'failed')`);
    const r = await zatcaSignTx(tx, businessId, documentId, userId);
    if (!r) throw new AppError("The bill couldn't be signed — see the device's last error on the Monitor tab.");
    await logEvent(tx, { businessId, userId, entity: "zatca", entityId: documentId, action: "resigned", changes: { replacedIcv: z.icv, replacedUuid: z.uuid } });
    return r;
  });
  const sent = await zatcaSubmitOne(documentId, businessId);
  return { qr: signed.qr, ...(sent.result as { status?: string; http?: number }) };
}

/**
 * Bills signed on a test device (developer sandbox / simulation) whose shop now signs on a Production device: ZATCA's
 * live system never had them (aipos: "Delete testing invoices"). `z` = zatca_documents, `d` = its document. The signing
 * unit is chosen as unitForShop does: the shop's own active unit, else the business-wide one.
 */
export const TEST_SIGNED_SQL = (businessId: number) => sql`
  z.business_id = ${businessId}
  and exists (select 1 from zatca_units tu where tu.id = z.unit_id and tu.env <> 'production' and tu.node is null)
  and (select u.env from zatca_units u
        where u.business_id = ${businessId} and u.status = 'active' and u.certificate is not null and u.node is null
          and (u.location_id = d.location_id or u.location_id is null)
        order by (u.location_id is null), u.id desc limit 1) = 'production'`;

/** How many bills were signed on test devices: all of them, and those whose shop now has a Production device (Settings › ZATCA). */
export async function zatcaTestSigned(businessId: number) {
  const db = await getDb();
  const [r] = await db.execute<{ total: number; ready: number }>(sql`
    select count(*)::int as total, count(*) filter (where ${TEST_SIGNED_SQL(businessId)})::int as ready
      from zatca_documents z join documents d on d.id = z.document_id
     where z.business_id = ${businessId} and exists (select 1 from zatca_units tu where tu.id = z.unit_id and tu.env <> 'production' and tu.node is null)`);
  return { total: r?.total ?? 0, ready: r?.ready ?? 0 };
}

/**
 * "Sign again on Production": each bill signed on a test device is signed again, oldest first, on its shop's Production
 * device (new UUID and counter in the live chain) and queued for ZATCA as usual. The test signature is kept in
 * zatca_versions (the bill's history). A bill that can't be signed (missing buyer details, …) keeps its test signature
 * and is counted as failed; the others go on.
 */
export async function zatcaResignTestBills(businessId: number, userId: number) {
  const db = await getDb();
  const rows = await db.execute<{ document_id: number }>(sql`
    select z.document_id::int from zatca_documents z join documents d on d.id = z.document_id
     where ${TEST_SIGNED_SQL(businessId)} order by d.created_at, d.id limit 200`);
  let signed = 0; const failed: string[] = [];
  for (const r of rows) {
    try {
      await db.transaction(async (t) => {
        const tx = t as unknown as Tx;
        const [z] = await tx.select({ z: s.zatcaDocuments, env: s.zatcaUnits.env }).from(s.zatcaDocuments).innerJoin(s.zatcaUnits, eq(s.zatcaUnits.id, s.zatcaDocuments.unitId))
          .where(and(eq(s.zatcaDocuments.documentId, r.document_id), eq(s.zatcaDocuments.businessId, businessId))).for("update", { of: s.zatcaDocuments });
        if (!z || z.env === "production") return;
        const d = z.z;
        await assertZatcaReady(tx, businessId, d.documentId);
        await tx.insert(s.zatcaVersions).values({ businessId, documentId: d.documentId, unitId: d.unitId, kind: d.kind, docType: d.docType, uuid: d.uuid, icv: d.icv, pih: d.pih, hash: d.hash, xml: d.xml, status: d.status, http: d.http, errors: d.errors, warnings: d.warnings, signedAt: d.createdAt });
        await tx.delete(s.zatcaDocuments).where(eq(s.zatcaDocuments.documentId, d.documentId));
        await tx.execute(sql`delete from jobs where idempotency_key = ${`zatca:${d.documentId}`} and status in ('done', 'failed')`);
        const out = await zatcaSignTx(tx, businessId, d.documentId, userId);
        if (!out) throw new AppError("couldn't be signed — see the device's last problem");
        const [after] = await tx.select({ env: s.zatcaUnits.env }).from(s.zatcaDocuments).innerJoin(s.zatcaUnits, eq(s.zatcaUnits.id, s.zatcaDocuments.unitId)).where(eq(s.zatcaDocuments.documentId, d.documentId));
        if (after?.env !== "production") throw new AppError("its shop doesn't sign on a Production device");
        await logEvent(tx, { businessId, userId, entity: "zatca", entityId: d.documentId, action: "resigned_production", changes: { testEnv: z.env, replacedIcv: d.icv, replacedUuid: d.uuid } });
      });
      signed++;
    } catch (e) {
      const [doc] = await db.select({ docNo: s.documents.docNo }).from(s.documents).where(eq(s.documents.id, r.document_id));
      failed.push(`${doc?.docNo ?? r.document_id}: ${e instanceof AppError ? e.message : "couldn't be signed"}`);
    }
  }
  return { signed, of: rows.length, failed };
}

/** A bill counts as "missing" once a unit that would sign it (its shop's, or the business-wide one) was active. */
export const MISSING_SQL = (businessId: number) => sql`
  d.business_id = ${businessId} and d.type in ('sale', 'sale_return', 'advance') and d.status = 'final'
  -- only bills made here: a PC is its own device and signs its own bills; their ZATCA records stay on that PC (not
  -- synced), so here they would always look unsigned and "Sign missing bills" would sign them a second time
  and coalesce(d.origin_node, 'W') in (coalesce(sync_node(), 'W'), 'L')
  and coalesce(d.meta->>'moneyOnly', '') <> 'true'  -- old money-only notes (no bill, no VAT) are not tax documents
  and ${OWN_NODE_SQL(sql`d.origin_node`)}  -- another PC's bill is signed there (docs/36 §9), never here
  and d.created_at >= coalesce((select min(u.created_at) from zatca_units u where u.business_id = ${businessId} and u.status = 'active' and u.node is null
                                   and (u.location_id is null or u.location_id = d.location_id)), 'infinity'::timestamptz)
  and not exists (select 1 from zatca_documents z where z.document_id = d.id)`;

/** Days before a certificate runs out when Settings › ZATCA and the dashboard start warning. */
export const CERT_WARN_DAYS = 30;

/** The units in use (one per shop that has its own, plus the business-wide one), the shops, and the latest bills — Settings › ZATCA. */
export async function zatcaOverview(businessId: number) {
  const db = await getDb();
  const all = await db.select({ id: s.zatcaUnits.id, locationId: s.zatcaUnits.locationId, shop: s.locations.name, env: s.zatcaUnits.env, status: s.zatcaUnits.status, commonName: s.zatcaUnits.commonName, serialNumber: s.zatcaUnits.serialNumber, orgUnit: s.zatcaUnits.orgUnit, icv: s.zatcaUnits.icv, certExpiresAt: s.zatcaUnits.certExpiresAt, lastError: s.zatcaUnits.lastError, updatedAt: s.zatcaUnits.updatedAt, node: s.zatcaUnits.node, nodeName: s.zatcaUnits.nodeName, seller: s.zatcaUnits.seller })
    .from(s.zatcaUnits).leftJoin(s.locations, eq(s.locations.id, s.zatcaUnits.locationId))
    .where(and(eq(s.zatcaUnits.businessId, businessId), sql`${s.zatcaUnits.status} <> 'retired'`))
    .orderBy(sql`${s.zatcaUnits.node} is not null`, s.zatcaUnits.node, sql`${s.zatcaUnits.locationId} is not null`, s.locations.name, desc(s.zatcaUnits.id));
  // the units that sign here (set up / renew on this screen), and — on the website — the PCs' units, shown read-only
  const units = all.filter((u) => !u.node);
  const pcUnits = all.filter((u) => !!u.node);
  const shops = await db.select({ id: s.locations.id, name: s.locations.name, code: s.locations.code, zatcaAddress: s.locations.zatcaAddress }).from(s.locations)
    .where(and(eq(s.locations.businessId, businessId), isNull(s.locations.deletedAt), eq(s.locations.isActive, true), eq(s.locations.isRentalFleet, false))).orderBy(s.locations.name);
  const counts = await db.execute<{ status: string; n: number }>(sql`select status, count(*)::int as n from zatca_documents where business_id = ${businessId} group by 1`);
  const recent = await db.execute<{ document_id: number; doc_no: string | null; shop: string | null; unit: string | null; kind: string; doc_type: string; icv: number; status: string; errors: string[] | null; warnings: string[] | null; submitted_at: Date | null }>(sql`
    select z.document_id::int, d.doc_no, l.name as shop, u.common_name as unit, z.kind, z.doc_type, z.icv::int, z.status, z.errors, z.warnings, z.submitted_at
      from zatca_documents z join documents d on d.id = z.document_id left join locations l on l.id = d.location_id join zatca_units u on u.id = z.unit_id
     where z.business_id = ${businessId} order by (z.status in ('rejected', 'error', 'pending')) desc, z.created_at desc limit 30`);
  const [missing] = await db.execute<{ n: number }>(sql`select count(*)::int as n from documents d where ${MISSING_SQL(businessId)}`);
  const withSeller = (list: typeof all) => list.map((u) => ({ ...u, seller: unitSellerOf(u.seller) }));
  return { units: withSeller(units), pcUnits: withSeller(pcUnits), shops: shops.map((l) => ({ id: l.id, name: l.name, code: l.code, address: shopAddress(l.zatcaAddress) })), counts: Object.fromEntries(counts.map((c) => [c.status, c.n])), recent, missing: missing?.n ?? 0 };
}

/** Units whose certificate runs out within CERT_WARN_DAYS (or already has): Settings › ZATCA warns (the dashboard reads zatcaAlerts). */
export async function zatcaExpiring(businessId: number) {
  const db = await getDb();
  return db.select({ id: s.zatcaUnits.id, commonName: s.zatcaUnits.commonName, shop: s.locations.name, certExpiresAt: s.zatcaUnits.certExpiresAt })
    .from(s.zatcaUnits).leftJoin(s.locations, eq(s.locations.id, s.zatcaUnits.locationId))
    .where(and(eq(s.zatcaUnits.businessId, businessId), eq(s.zatcaUnits.status, "active"), sql`${s.zatcaUnits.certExpiresAt} < now() + make_interval(days => ${CERT_WARN_DAYS})`))
    .orderBy(s.zatcaUnits.certExpiresAt);
}

/** Sign bills made after their unit was set up that have no signature (a failure at the till), oldest first. */
export async function zatcaSignMissing(businessId: number, userId: number) {
  const db = await getDb();
  const rows = await db.execute<{ id: number }>(sql`select d.id::int from documents d where ${MISSING_SQL(businessId)} order by d.created_at, d.id limit 200`);
  let signed = 0;
  for (const r of rows) if (await db.transaction((tx) => zatcaSignTx(tx as Tx, businessId, r.id, userId))) signed++;
  return { signed, of: rows.length };
}

/** Queue every pending / failed submission again. */
export async function zatcaRetry(businessId: number) {
  const db = await getDb();
  const rows = await db.execute<{ document_id: number }>(sql`select document_id::int from zatca_documents where business_id = ${businessId} and status in ('pending', 'error')`); // a rejected bill sent again unchanged is only rejected again: "Fix and sign again"
  for (const r of rows) {
    await db.execute(sql`delete from jobs where idempotency_key = ${`zatca:${r.document_id}`} and status in ('done', 'failed')`);
    await db.insert(s.jobs).values({ kind: ZATCA_JOB, class: "light", payload: { documentId: r.document_id }, businessId, priority: 2, maxAttempts: 10, idempotencyKey: `zatca:${r.document_id}` }).onConflictDoNothing();
  }
  return rows.length;
}

export type OnboardInput = { env: ZatcaEnv; otp: string; commonName: string; serialNumber: string; orgUnit: string; invoiceTypes: string; /** the shop this unit signs for; null = the whole business */ locationId: number | null;
  /** the company and branch this device signs as (Settings › ZATCA › Set up a unit) */ seller: UnitSeller };

/** The compliance samples ZATCA checks before it issues a production CSID: each kind the unit will issue × invoice / credit / debit. */
export function complianceSamples(base: Omit<ZatcaInvoice, "kind" | "type" | "id" | "uuid" | "icv" | "pih" | "lines" | "billingRef" | "reason" | "buyer" | "deliveryDate">, invoiceTypes: string) {
  const kinds = [...(invoiceTypes[0] === "1" ? ["standard" as const] : []), ...(invoiceTypes[1] === "1" ? ["simplified" as const] : [])];
  const out: Array<Omit<ZatcaInvoice, "icv" | "pih">> = [];
  for (const kind of kinds) for (const type of ["invoice", "credit", "debit"] as const) {
    out.push({
      ...base, kind, type, id: `${kind === "standard" ? "STD" : "SMP"}-${type.toUpperCase()}-1`, uuid: crypto.randomUUID(),
      billingRef: type === "invoice" ? null : { id: `${kind === "standard" ? "STD" : "SMP"}-INVOICE-1`, issueDate: base.issueDate },
      reason: type === "credit" ? "Returned items" : type === "debit" ? "Price correction" : null,
      buyer: kind === "standard" ? { name: "Compliance Test Buyer", vatNumber: "300000000000003", address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Riyadh", postalZone: "23333" } } : null,
      deliveryDate: kind === "standard" ? base.issueDate : null,
      lines: [{ name: "Compliance test item", quantity: 1, unitCode: "PCE", price: 100, cat: "S", rate: 15 }],
    });
  }
  return out;
}

/**
 * Onboard (or re-onboard) an EGS unit for the whole business or one shop: CSR → compliance CSID → sample checks →
 * production CSID. Network calls run outside any transaction; the unit row is written once at the end, retiring only
 * the earlier unit of the same shop (or the earlier business-wide unit) — other shops keep signing.
 */
/** Encrypting stored secrets needs DB_CRED_KEY (a server secret; each desktop install has its own). */
export async function assertCanKeepKeys() {
  try { if ((await open(await seal("check"))) === "check") return; } catch { /* below */ }
  throw new AppError("This install can't store a device's keys (its encryption key is missing). Update the app and restart it, then set the device up again. Nothing was sent to ZATCA.", "otp");
}

export async function zatcaOnboard(businessId: number, userId: number, input: OnboardInput) {
  const db = await getDb();
  const [b] = await db.select({ timeZone: s.businesses.timeZone, currencyCode: s.businesses.currencyCode }).from(s.businesses).where(eq(s.businesses.id, businessId));
  if (input.locationId != null) {
    const [shop] = await db.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.id, input.locationId), eq(s.locations.businessId, businessId), isNull(s.locations.deletedAt)));
    if (!shop) throw new AppError("Shop not found", "locationId");
  }
  // the company and branch as typed on the device form — kept on the device, used for its CSR and every bill it signs
  const me: UnitSeller = { name: input.seller.name.trim(), vatNumber: input.seller.vatNumber.trim(), crn: input.seller.crn.trim(), industry: input.seller.industry.trim() || "Retail", address: shopAddress(input.seller.address) };
  const bad = Object.entries(unitSellerProblems(me));
  if (bad.length) throw new AppError(`Check the device's details: ${bad.map(([k, m]) => `${k} — ${m}`).join("; ")}`, bad[0]![0]);
  const sandboxVat = sandboxVatProblem(input.env, me.vatNumber);
  if (sandboxVat) throw new AppError(sandboxVat, "vatNumber");
  // the device's key and secrets are stored encrypted: check that works before ZATCA registers the device and takes the OTP
  await assertCanKeepKeys();
  const a = me.address;
  const vat = me.vatNumber;
  const key = newPrivateKey();
  const egs: EgsInfo = { commonName: input.commonName, serialNumber: input.serialNumber, orgUnit: input.orgUnit, org: me.name, vatNumber: vat, invoiceTypes: input.invoiceTypes, address: egsAddress(a), industry: me.industry };
  const csr = buildCsr(key, egs, input.env);
  const compliance = await complianceCsid(input.env, csr.forApi, input.otp.trim());
  if ("error" in compliance) throw new AppError(compliance.error, "otp");
  const cert = readCertificate(compliance.token);
  const now = fmt(new Date(), b!.timeZone || "Asia/Riyadh");
  const base = { issueDate: now.date, issueTime: now.time, currency: b!.currencyCode || "SAR", seller: { name: me.name, vatNumber: vat, crn: me.crn || null, address: { street: a.street, building: a.building, district: a.district, city: a.city, postalZone: a.postalZone } }, paymentCode: "10" };
  let pih = FIRST_PIH; let icv = 0; const failures: string[] = [];
  for (const sample of complianceSamples(base, input.invoiceTypes)) {
    const signed = signInvoice({ ...sample, icv: ++icv, pih }, key, cert.base64, new Date());
    pih = signed.hash;
    const r = await complianceCheck(input.env, compliance, signed.xml, signed.hash, sample.uuid);
    if (!r.ok) failures.push(`${sample.kind} ${sample.type}: ${r.errors.join("; ") || r.status}`);
  }
  if (failures.length) throw new AppError(`ZATCA's compliance check failed — ${failures.join(" · ")}`.slice(0, 1500));
  const production = await productionCsid(input.env, compliance);
  if ("error" in production) throw new AppError(production.error);
  const pcert = readCertificate(production.token);
  await db.transaction(async (tx) => {
    await retireUnitsTx(tx as unknown as Tx, businessId, input.locationId);
    await tx.insert(s.zatcaUnits).values({
      businessId, locationId: input.locationId, env: input.env, commonName: input.commonName, serialNumber: input.serialNumber, orgUnit: input.orgUnit, invoiceTypes: input.invoiceTypes, seller: me,
      privateKey: await seal(keyToHex(key)), csr: csr.pem, complianceRequestId: compliance.requestId ?? null, complianceToken: compliance.token, complianceSecret: await seal(compliance.secret),
      productionToken: production.token, productionSecret: await seal(production.secret), certificate: pcert.base64, certExpiresAt: pcert.notAfter,
      status: "active", icv: 0, lastHash: FIRST_PIH,
    });
    await logEvent(tx, { businessId, userId, entity: "zatca", entityId: businessId, action: "onboarded", changes: { env: input.env, commonName: input.commonName, locationId: input.locationId, certExpiresAt: pcert.notAfter, seller: { name: me.name, vatNumber: me.vatNumber, crn: me.crn } } });
  });
  return { env: input.env, certExpiresAt: pcert.notAfter };
}

/**
 * Renew a device's certificate (docs/36 L1): a new key and CSR with the device's own details, the OTP from the Fatoora
 * portal, sent with its current production CSID. The unit row keeps its counter (ICV) and last hash, so the chain goes
 * on; key, CSR, certificate and production login change in one update — a bill is signed with the old pair or the new
 * one, never a mix. Nothing changes when ZATCA refuses.
 */
export async function zatcaRenew(businessId: number, userId: number, input: { unitId: number; otp: string }) {
  const db = await getDb();
  const [u] = await db.select().from(s.zatcaUnits).where(and(eq(s.zatcaUnits.id, input.unitId), eq(s.zatcaUnits.businessId, businessId), eq(s.zatcaUnits.status, "active")));
  if (u?.node) throw new AppError(`This device is on PC ${u.nodeName ? `${u.nodeName} (${u.node})` : u.node} — renew its certificate on that PC.`);
  if (!u || !u.productionToken || !u.productionSecret) throw new AppError("Device not found, or not set up yet — set it up instead");
  const [b] = await db.select({ name: s.businesses.name, taxNumber1: s.businesses.taxNumber1, settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, businessId));
  const z = zatcaSettings(b!.settings);
  let shop: { zatcaAddress: unknown } | undefined;
  if (u.locationId != null) [shop] = await db.select({ zatcaAddress: s.locations.zatcaAddress }).from(s.locations).where(eq(s.locations.id, u.locationId));
  // the device renews as the company it was set up as (its own details), else — an older device — as the business
  const own = unitSellerOf(u.seller);
  const me = sellerOfUnit(own, b!, z, shop?.zatcaAddress);
  if (!own) { const problems = sellerProblems(b!, z, me.address); if (problems.length) throw new AppError(`Fill in first: ${problems.join(", ")}.`); }
  const a = me.address;
  const key = newPrivateKey();
  const egs: EgsInfo = { commonName: u.commonName, serialNumber: u.serialNumber, orgUnit: u.orgUnit, org: me.name, vatNumber: me.vatNumber, invoiceTypes: u.invoiceTypes,
    address: egsAddress(a), industry: me.industry || "Retail" };
  const env = u.env as ZatcaEnv;
  const csr = buildCsr(key, egs, env);
  const otp = input.otp.trim();
  if (!/^\d{6}$/.test(otp)) throw new AppError("The OTP is 6 digits", "otp");
  const renewed = await renewProductionCsid(env, { token: u.productionToken, secret: await open(u.productionSecret) }, csr.forApi, otp);
  if ("error" in renewed) throw new AppError(renewed.error, "otp");
  const cert = readCertificate(renewed.token);
  await db.transaction(async (tx) => {
    const r = await tx.update(s.zatcaUnits).set({ privateKey: await seal(keyToHex(key)), csr: csr.pem, productionToken: renewed.token, productionSecret: await seal(renewed.secret),
      certificate: cert.base64, certExpiresAt: cert.notAfter, lastError: null, updatedAt: new Date() })
      .where(and(eq(s.zatcaUnits.id, u.id), eq(s.zatcaUnits.status, "active"))).returning({ id: s.zatcaUnits.id });
    if (!r.length) throw new AppError("This device was replaced while renewing — nothing changed");
    await logEvent(tx, { businessId, userId, entity: "zatca", entityId: u.id, action: "renewed", changes: { device: u.commonName, from: u.certExpiresAt, to: cert.notAfter } });
  });
  return { device: u.commonName, certExpiresAt: cert.notAfter };
}

/** Retire the units of one shop (or the business-wide ones: null) — never another shop's. */
export async function retireUnitsTx(tx: Tx, businessId: number, locationId: number | null) {
  await tx.update(s.zatcaUnits).set({ status: "retired", updatedAt: new Date() })
    .where(and(eq(s.zatcaUnits.businessId, businessId), sql`${s.zatcaUnits.status} <> 'retired'`, isNull(s.zatcaUnits.node), locationId == null ? isNull(s.zatcaUnits.locationId) : eq(s.zatcaUnits.locationId, locationId)));
}

/** Save one shop's national address for ZATCA (empty = use the business's). */
export async function saveShopZatcaAddress(businessId: number, locationId: number, address: ZatcaShopAddress) {
  const db = await getDb();
  const empty = Object.values(address).every((v) => !v);
  if (!empty) { const p = addressProblems(address); if (p.length) throw new AppError(`Fill in: ${p.join(", ")} — or leave every field empty to use the business address.`); }
  const r = await db.update(s.locations).set({ zatcaAddress: empty ? {} : address, updatedAt: new Date() })
    .where(and(eq(s.locations.id, locationId), eq(s.locations.businessId, businessId), isNull(s.locations.deletedAt))).returning({ id: s.locations.id });
  if (!r.length) throw new AppError("Shop not found");
}
