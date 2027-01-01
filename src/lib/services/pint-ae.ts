import "server-only";
import { createHash } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { Tx } from "./stock";
import { COUNTRIES } from "@/lib/countries";
import { emirateOf } from "@/lib/uae/emirates";
import { AE_ID_TYPES, type AeIdType, type AeLegalId } from "@/lib/uae/legal-id";
import { AE_CREDIT_REASON, exemptCodeOf, gtinOf, pintAeProblems, pintAeXml, rcGoodsOf, type AeCat, type AeCharge, type AeLine, type PintAeInvoice } from "@/lib/uae/pint-ae";
import { uaeSettings } from "@/lib/uae/settings";
import { einvScope, peppolIdOf } from "@/lib/uae/scope";
import { fitBill, taxableFor } from "@/lib/zatca/fit";

/**
 * A UAE bill as PINT AE XML (docs/modules/tax-and-invoice-templates.md §UAE), for the business's Accredited Service
 * Provider. Only a bill in scope (lib/uae/scope.ts: a business — with or without a TRN — or a business abroad) or its
 * credit note; null for consumers, the walk-in customer and the same VAT tax group. `problems` = what a provider would
 * refuse, in words (lib/uae/pint-ae.ts pintAeProblems); a file with problems is never sent.
 */
const UNIT: Record<string, string> = { pcs: "C62", pc: "C62", nos: "C62", kg: "KGM", g: "GRM", gm: "GRM", l: "LTR", ltr: "LTR", ml: "MLT", m: "MTR", hr: "HUR", hour: "HUR", day: "DAY", box: "XBX", pack: "XPK" };
const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);

export function aeCategory(unitTax: Decimal.Value, category: string | null): AeCat {
  const n = category ?? "";
  if (/reverse charge/i.test(n)) return "AE";
  if (new Decimal(unitTax).abs().gt(0.00001)) return "S";
  if (/out of scope|not subject/i.test(n)) return "O";
  if (/exempt/i.test(n)) return "E";
  return "Z";
}

export type PintAeBusiness = { id: number; name: string; taxNumber1: string | null; settings: unknown; timeZone: string | null; currencyCode: string | null };
export type PintAeDoc = { filename: string; xml: string; docNo: string; kind: "invoice" | "credit"; buyerTrn: string; buyerEndpoint: string; problems: string[] };

export async function pintAeOf(session: Session, documentId: number): Promise<PintAeDoc | null> {
  return pintAeOfTx((await getDb()) as unknown as Tx, session.business! as PintAeBusiness, documentId);
}

/** The invoice's UUID (BTAE-07): always the same for the same bill, so a bill sent again is the same invoice. */
function uuidOf(publicId: string) {
  const h = createHash("sha1").update(`quikpair:pint-ae:${publicId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** A saved country ("OM", "Oman") as its two letters; null when unknown. */
function countryCode(v: string | null | undefined) {
  const t = (v ?? "").trim().toLowerCase();
  return t ? COUNTRIES.find((c) => c.code.toLowerCase() === t || c.name.toLowerCase() === t)?.code ?? null : null;
}

/** How the bill was paid, in the UAE's code list (UNCL 4461). A transfer must name the account, so without an IBAN it is "not defined". */
async function paymentOf(db: Tx, documentId: number): Promise<{ paymentCode: string; iban: string | null }> {
  const [m] = await db.execute<{ kind: string | null; is_cash: boolean | null; account: string | null }>(sql`
    select pm.kind, pm.is_cash, pa2.account_number as account from payment_allocations pa join payments p on p.id = pa.payment_id
      join payment_methods pm on pm.id = p.payment_method_id left join payment_accounts pa2 on pa2.id = p.account_id
     where pa.document_id = ${documentId} and p.deleted_at is null group by 1, 2, 3 order by sum(pa.amount) desc limit 1`);
  const iban = (m?.account ?? "").replace(/\s/g, "").toUpperCase();
  const code = !m ? "1" : m.is_cash || m.kind === "cash" ? "10" : m.kind === "card" ? "54" : m.kind === "cheque" ? "20" : m.kind === "bank" && /^AE\d{21}$/.test(iban) ? "30" : "1";
  return { paymentCode: code, iban: code === "30" ? iban : null };
}

/** The same, for a job or a transaction: the business row instead of the session. */
export async function pintAeOfTx(db: Tx, b: PintAeBusiness, documentId: number): Promise<PintAeDoc | null> {
  const bid = b.id;
  const [d] = await db.select().from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, bid)));
  if (!d || !["sale", "sale_return"].includes(d.type) || d.status !== "final") return null;
  const [c] = d.contactId ? await db.select({ name: s.contacts.displayName, taxNumber: s.contacts.taxNumber, gstType: s.contacts.gstType, isDefault: s.contacts.isDefault,
    entityType: s.contacts.entityType, einvExcluded: s.contacts.einvExcluded, idType: s.contacts.buyerIdScheme, idNumber: s.contacts.buyerId, idAuthority: s.contacts.buyerIdAuthority })
    .from(s.contacts).where(and(eq(s.contacts.id, d.contactId), eq(s.contacts.businessId, bid))) : [];
  const sc = einvScope(c);
  if (!c || !sc.send) return null;
  const exportSale = sc.kind === "export", u = uaeSettings(b.settings);
  const [addr] = await db.select().from(s.contactAddresses).where(eq(s.contactAddresses.contactId, d.contactId!)).orderBy(desc(s.contactAddresses.isDefaultBilling), s.contactAddresses.id).limit(1);
  const [loc] = d.locationId ? await db.select().from(s.locations).where(eq(s.locations.id, d.locationId)) : [];
  const rows = await db.execute<{ name: string; quantity: string; before: string; disc_type: string | null; disc_value: string | null; unit_price_exc: string; unit_price_inc: string; unit_tax: string; line_total: string; tax_rate: string;
    category: string | null; category_id: string | null; unit: string | null; sku: string | null; barcode: string | null; hs: string | null; goods: boolean }>(sql`
    select coalesce(nullif(dl.description, ''), p.name || case when v.name is not null and v.name <> 'DEFAULT' then ' - ' || v.name else '' end) as name,
           dl.quantity::text, dl.unit_price_before_discount::text as before, dl.line_discount_type as disc_type, dl.line_discount_value::text as disc_value,
           dl.unit_price_exc::text, dl.unit_price_inc::text, dl.unit_tax::text, dl.line_total::text, coalesce(dl.tax_rate, 0)::text as tax_rate,
           tc.name as category, dl.tax_category_id::text as category_id, u.short_name as unit, v.sku, v.barcode, p.hsn_code as hs, p.manage_stock as goods
      from document_lines dl join products p on p.id = dl.product_id left join variations v on v.id = dl.variation_id
      left join tax_categories tc on tc.id = dl.tax_category_id left join units u on u.id = coalesce(dl.unit_id, p.unit_id)
     where dl.document_id = ${documentId} order by dl.line_no`);

  // What the buyer pays, fitted to the rules' arithmetic as for ZATCA (zatca/fit.ts): each line's VAT-inclusive total
  // less its share of the bill discount, shipping and other charges in the main supply's category, round-off apart.
  const sub = D(d.subtotal);
  const factor = sub.gt(0) ? Decimal.max(Decimal.min(sub.minus(d.discountAmount).div(sub), 1), 0) : D(1);
  // margin scheme: the price is given whole, its VAT is not shown (category N, IBR-116-AE)
  const cats = rows.map((r) => { const k = aeCategory(r.unit_tax, r.category); return k === "S" && u.marginScheme ? ("N" as const) : k; });
  const supply = (r: (typeof rows)[number]) => (D(r.unit_tax).gt(0) ? D(r.tax_rate).toFixed(2) : `0|${r.category_id ?? ""}`);
  const fit = fitBill<AeCat>(rows.map((r, i) => ({ inc: D(r.line_total).times(factor), cat: cats[i]!, rate: cats[i] === "S" ? r.tax_rate : 0, code: cats[i] === "E" ? exemptCodeOf(r.category) : null, supply: supply(r) })), [
    { reason: "Shipping", reasonCode: "SAA", inc: d.shippingCharges ?? 0 },
    ...((d.otherCharges ?? []) as Array<{ label?: string; amount?: string | number }>).map((x) => ({ reason: x.label || "Other charges", inc: x.amount ?? 0 })),
  ]);
  const lines: AeLine[] = rows.map((r, i) => {
    const cat = cats[i]!, unit = D(cat === "N" ? r.unit_price_inc : r.unit_price_exc);
    // the price before the line's own discount, on the same (net) footing: the discount is a share of the price either way
    const before = D(r.before), off = r.disc_type === "percentage" ? before.times(D(r.disc_value)).div(100) : r.disc_type ? D(r.disc_value) : D(0);
    const after = before.minus(off), hs = (r.hs ?? "").replace(/[\s.]/g, "");
    return { name: r.name, quantity: r.quantity, unitCode: UNIT[(r.unit ?? "").trim().toLowerCase()] ?? "C62", price: unit.times(factor), net: fit.nets[i],
      gross: after.gt(0) ? unit.times(before).div(after) : null, cat, rate: cat === "S" || cat === "N" ? r.tax_rate : 0,
      exemptCode: cat === "E" ? exemptCodeOf(r.category) : null, goodsType: cat === "AE" ? rcGoodsOf(r.category) : null,
      sku: r.sku, gtin: gtinOf(r.barcode), hsCode: r.goods && /^\d{4,12}$/.test(hs) ? hs : null };
  });
  // a charge can't be under the margin scheme (IBR-114-AE): it carries ordinary VAT
  const charges: AeCharge[] = fit.charges.map((x) => (x.cat === "N"
    ? { reason: x.reason, reasonCode: x.reasonCode, net: taxableFor(x.net, D(5)), cat: "S", rate: 5 }
    : { reason: x.reason, reasonCode: x.reasonCode, net: x.net, cat: x.cat, rate: x.rate, exemptCode: x.code }));

  const date = (x: Date | string) => new Intl.DateTimeFormat("en-CA", { timeZone: b.timeZone || "Asia/Dubai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(x));
  const credit = d.type === "sale_return";
  let billingRef: PintAeInvoice["billingRef"] = null;
  if ((credit || d.subType === "debit") && d.parentId) {
    const [p] = await db.select({ docNo: s.documents.docNo, docDate: s.documents.docDate }).from(s.documents).where(and(eq(s.documents.id, d.parentId), eq(s.documents.businessId, bid)));
    if (p) billingRef = { id: p.docNo ?? String(d.parentId), issueDate: date(p.docDate) };
  }
  const currency = b.currencyCode || "AED";
  const buyerId: AeLegalId | null = c.idNumber && (c.idType ?? "") in AE_ID_TYPES ? { type: c.idType as AeIdType, id: c.idNumber, authority: c.idType === "PAS" ? c.idAuthority?.toUpperCase() : c.idAuthority } : null;
  const inv: PintAeInvoice = {
    type: credit ? "credit" : "invoice",
    id: d.docNo ?? `D${d.id}`, uuid: uuidOf(d.publicId), issueDate: date(d.docDate), dueDate: d.dueDate ?? null,
    currency, aedRate: currency === "AED" ? null : u.aedRate || null, billingRef,
    // goods came back, or (a price-only note, notes-post.ts) the agreed price changed
    creditReason: credit ? ((d.meta as { priceOnly?: boolean } | null)?.priceOnly ? AE_CREDIT_REASON.price : AE_CREDIT_REASON.returned) : null,
    // the file carries the margin-scheme flag only when everything on the bill is under it (pintAeXml)
    flags: { exports: exportSale, freeZone: u.freeZone && !exportSale, marginScheme: cats.includes("N") },
    seller: { name: b.name, trn: b.taxNumber1, street: [loc?.addressLine1, loc?.addressLine2].filter(Boolean).join(", ") || null, city: loc?.city ?? null,
      emirate: (emirateOf(loc?.state) ?? emirateOf(loc?.city))?.code ?? null, postalZone: loc?.zipCode ?? null,
      legalId: u.legalId ? { type: u.legalIdType, id: u.legalId, authority: u.legalIdType === "PAS" ? u.legalIdAuthority.toUpperCase() : u.legalIdAuthority || null } : null },
    buyer: { name: c.name, trn: sc.trn, endpoint: sc.endpoint, street: [addr?.line1, addr?.line2].filter(Boolean).join(", ") || null, city: addr?.city ?? null,
      emirate: exportSale ? addr?.state ?? null : (emirateOf(addr?.state) ?? emirateOf(addr?.city))?.code ?? null, postalZone: addr?.zipCode ?? null,
      country: exportSale ? countryCode(addr?.country) ?? undefined : "AE", legalId: buyerId },
    lines, charges, payable: d.grandTotal,
    ...(credit ? {} : await paymentOf(db, documentId)),
  };
  return { filename: `${inv.id.replace(/[^\w.-]+/g, "_")}-pint-ae.xml`, xml: pintAeXml(inv), docNo: inv.id, kind: inv.type, buyerTrn: sc.trn ?? "", buyerEndpoint: peppolIdOf(sc), problems: pintAeProblems(inv) };
}
