import "server-only";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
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
import { buildCsr, keyFromHex, keyToHex, newPrivateKey, readCertificate, type EgsInfo, type ZatcaEnv } from "@/lib/zatca/csr";
import { clearInvoice, complianceCheck, complianceCsid, productionCsid, reportInvoice, type Csid } from "@/lib/zatca/api";
import { logEvent } from "@/lib/db/log";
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

export type ZatcaSettings = {
  phase2: boolean;
  /** Commercial registration number (CRN) — the seller's other ID on every invoice. */
  crn: string; street: string; building: string; district: string; city: string; postalZone: string; additional: string;
  industry: string;
};
export function zatcaSettings(settings: unknown): ZatcaSettings {
  const z = ((settings as Record<string, unknown> | null)?.zatca ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof z[k] === "string" ? (z[k] as string) : "");
  return { phase2: z.phase2 === true, crn: str("crn"), street: str("street"), building: str("building"), district: str("district"), city: str("city"), postalZone: str("postalZone"), additional: str("additional"), industry: str("industry") };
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

const fmt = (d: Date, tz: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}:${p.second}` };
};

/** The ZATCA invoice of a final sale / sale return (pure read). */
export async function zatcaInvoiceOf(tx: Tx, businessId: number, documentId: number, chain: { icv: number; pih: string }): Promise<ZatcaInvoice> {
  const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, businessId)));
  if (!d || !["sale", "sale_return"].includes(d.type)) throw new AppError("Only sales and sale returns go to ZATCA");
  const [b] = await tx.select({ name: s.businesses.name, taxNumber1: s.businesses.taxNumber1, settings: s.businesses.settings, timeZone: s.businesses.timeZone, currencyCode: s.businesses.currencyCode }).from(s.businesses).where(eq(s.businesses.id, businessId));
  const z = zatcaSettings(b!.settings);
  const [loc] = d.locationId ? await tx.select({ zatcaAddress: s.locations.zatcaAddress }).from(s.locations).where(eq(s.locations.id, d.locationId)) : [];
  const [c] = d.contactId ? await tx.select({ name: s.contacts.displayName, taxNumber: s.contacts.taxNumber, gstType: s.contacts.gstType, isDefault: s.contacts.isDefault }).from(s.contacts).where(eq(s.contacts.id, d.contactId)) : [];
  const [addr] = d.contactId ? await tx.select().from(s.contactAddresses).where(eq(s.contactAddresses.contactId, d.contactId)).orderBy(desc(s.contactAddresses.isDefaultBilling)).limit(1) : [];
  const abroad = c?.gstType === "export";
  const buyerVat = c && !c.isDefault && validSaudiVat(c.taxNumber) ? c.taxNumber!.trim() : null;
  const kind = buyerVat ? "standard" : "simplified";
  const rows = await tx.execute<{ name: string; quantity: string; unit_price_exc: string; unit_tax: string; line_total: string; tax_rate: string; category: string | null; unit: string | null }>(sql`
    select coalesce(nullif(dl.description, ''), p.name || case when v.name is not null and v.name <> 'DEFAULT' then ' - ' || v.name else '' end) as name,
           dl.quantity::text, dl.unit_price_exc::text, dl.unit_tax::text, dl.line_total::text, coalesce(dl.tax_rate, 0)::text as tax_rate, tc.name as category, u.short_name as unit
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
  const fit = fitBill(rows.map((r, i) => ({ inc: new Decimal(r.line_total).times(factor), cat: cats[i]!.cat, rate: cats[i]!.cat === "S" ? r.tax_rate : 0, code: cats[i]!.code, reason: cats[i]!.reason })), charges);
  const lines: ZatcaLine[] = rows.map((r, i) => {
    const k = cats[i]!;
    return { name: r.name, quantity: r.quantity, unitCode: unitCode(r.unit), price: new Decimal(r.unit_price_exc).times(factor), net: fit.nets[i], cat: k.cat, rate: k.cat === "S" ? r.tax_rate : 0, exemptionCode: k.code, exemptionReason: k.reason };
  });
  const when = fmt(d.docDate, b!.timeZone || "Asia/Riyadh");
  let billingRef: ZatcaInvoice["billingRef"] = null;
  if (d.type === "sale_return" && d.parentId) {
    const [p] = await tx.select({ docNo: s.documents.docNo, docDate: s.documents.docDate }).from(s.documents).where(eq(s.documents.id, d.parentId));
    if (p) billingRef = { id: p.docNo ?? String(d.parentId), issueDate: fmt(p.docDate, b!.timeZone || "Asia/Riyadh").date };
  }
  const a = sellerAddressFor(z, loc?.zatcaAddress);
  const address: ZatcaAddress = { street: a.street, building: a.building, district: a.district, city: a.city, postalZone: a.postalZone, additional: a.additional || undefined };
  return {
    kind, type: d.type === "sale_return" ? "credit" : "invoice",
    id: d.docNo ?? `D${d.id}`, uuid: crypto.randomUUID(), issueDate: when.date, issueTime: when.time,
    currency: b!.currencyCode || "SAR", icv: chain.icv, pih: chain.pih, billingRef,
    reason: d.type === "sale_return" ? (d.notes || "Return of goods") : null,
    seller: { name: b!.name, vatNumber: (b!.taxNumber1 ?? "").trim(), crn: z.crn || null, address },
    buyer: c && !c.isDefault ? {
      name: c.name, vatNumber: buyerVat,
      address: kind === "standard" || addr ? { street: addr?.line1 || "-", building: (addr?.line2 ?? "").match(/\d{4}/)?.[0] ?? "0000", district: addr?.landmark || addr?.city || "-", city: addr?.city || "-", postalZone: addr?.zipCode || "00000", country: abroad ? (addr?.country || "SA").slice(0, 2).toUpperCase() : "SA" } : null,
    } : null,
    deliveryDate: kind === "standard" ? when.date : null,
    paymentCode: "10",
    lines,
    charges: fit.charges,
    payable: d.grandTotal,
  };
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
    .where(and(eq(s.zatcaUnits.businessId, businessId), eq(s.zatcaUnits.status, "active"),
      locationId == null ? isNull(s.zatcaUnits.locationId) : or(eq(s.zatcaUnits.locationId, locationId), isNull(s.zatcaUnits.locationId))))
    .orderBy(sql`${s.zatcaUnits.locationId} is null`, desc(s.zatcaUnits.id)).limit(1).for("update");
  return unit ?? null;
}

/**
 * Sign a final sale / sale return into the unit's chain, inside the document's transaction, and queue its submission.
 * Never fails the bill: a problem (no active unit, bad seller details) is written to the unit and the audit log, and
 * Settings › ZATCA shows it — the bill can be signed later with "Sign missing bills".
 */
export async function zatcaSignTx(tx: Tx, businessId: number, documentId: number, userId?: number): Promise<{ qr: string } | null> {
  const [doc] = await tx.select({ locationId: s.documents.locationId }).from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, businessId)));
  const unit = await unitForShop(tx, businessId, doc?.locationId ?? null);
  if (!unit || !unit.certificate) return null;
  const [done] = await tx.select({ qr: s.zatcaDocuments.qr }).from(s.zatcaDocuments).where(eq(s.zatcaDocuments.documentId, documentId));
  if (done) return done;
  try {
    return await (tx as unknown as { transaction: <T>(f: (sp: Tx) => Promise<T>) => Promise<T> }).transaction(async (sp) => {
      const key = keyFromHex(await open(unit.privateKey));
      const inv = await zatcaInvoiceOf(sp, businessId, documentId, { icv: unit.icv + 1, pih: unit.lastHash ?? FIRST_PIH });
      const signed = signInvoice(inv, key, unit.certificate!, new Date());
      await sp.insert(s.zatcaDocuments).values({ documentId, businessId, unitId: unit.id, kind: inv.kind, docType: inv.type, uuid: inv.uuid, icv: inv.icv, pih: inv.pih, hash: signed.hash, qr: signed.qr, xml: signed.xml });
      await sp.update(s.zatcaUnits).set({ icv: inv.icv, lastHash: signed.hash, lastError: null, updatedAt: new Date() }).where(eq(s.zatcaUnits.id, unit.id));
      await sp.insert(s.jobs).values({ kind: ZATCA_JOB, class: "light", payload: { documentId }, businessId, priority: inv.kind === "standard" ? 1 : 3, maxAttempts: 10, idempotencyKey: `zatca:${documentId}` }).onConflictDoNothing();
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
 * cleared XML and, until then, no QR and a line saying it is not yet a tax invoice.
 */
export function zatcaPrintable(z: { kind: string; qr: string; clearedXml: string | null; status: string } | null | undefined): { qr: string | null; pending: string | null } | null {
  if (!z) return null;
  if (z.kind !== "standard") return { qr: z.qr, pending: null };
  if (z.clearedXml) return { qr: qrOfXml(z.clearedXml) ?? z.qr, pending: null };
  return { qr: null, pending: z.status === "rejected" ? "Rejected by ZATCA — not a valid tax invoice" : "Awaiting ZATCA clearance — not yet a valid tax invoice" };
}

/** A bill ZATCA already has can't be changed or cancelled — it is corrected with a credit note (a return). */
export async function assertNotWithZatca(tx: Tx, documentId: number) {
  const [z] = await tx.select({ status: s.zatcaDocuments.status }).from(s.zatcaDocuments).where(eq(s.zatcaDocuments.documentId, documentId));
  if (z) throw new AppError("This bill is signed for ZATCA, so it can't be edited or cancelled — make a return (credit note) for it and bill again.");
  // India: a bill with a live IRN is fixed too — cancel the IRN on the portal first (within 24 h), or make a credit note
  const [d] = await tx.select({ irn: sql<string | null>`${s.documents.meta}->'einvoice'->>'status'`, asp: sql<string | null>`${s.documents.meta}->'pintAe'->>'status'` }).from(s.documents).where(eq(s.documents.id, documentId));
  // UAE: a bill the ASP already has (sent / delivered) is corrected with a credit note too
  if (d?.asp === "sent" || d?.asp === "delivered") throw new AppError("This bill was sent to your ASP as a UAE e-invoice, so it can't be edited or cancelled — make a return (credit note) for it.");
  if (d?.irn === "generated") throw new AppError("This bill has an IRN (GST e-invoice), so it can't be edited or cancelled — cancel the IRN first (within 24 hours) or make a credit note.");
}

type JobRow = typeof s.jobs.$inferSelect;
const unseal = async (v: string | null) => (v ? open(v) : "");

/** The `zatca_submit` job: report (simplified) or clear (standard) one signed bill; network trouble retries. */
export async function zatcaSubmitJob(job: JobRow): Promise<{ done: true; result?: unknown }> {
  const raw = job as unknown as Record<string, unknown>;
  const documentId = Number((job.payload as { documentId?: number } | null)?.documentId);
  const attempts = Number(raw.attempts ?? 1), max = Number(raw.maxAttempts ?? raw.max_attempts ?? 10);
  const r = await zatcaSubmitOne(documentId);
  if (r.retry && attempts < max) throw new Error(r.message);
  return { done: true, result: r.result };
}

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
  const r = z.kind === "standard" ? await clearInvoice(env, csid, z.xml, z.hash, z.uuid) : await reportInvoice(env, csid, z.xml, z.hash, z.uuid);
  const accepted = r.ok || r.http === 409; // 409: ZATCA already has it
  const status = accepted ? (r.warnings.length ? "warning" : z.kind === "standard" ? "cleared" : "reported") : r.retry ? "pending" : "rejected";
  // a cleared standard invoice is ZATCA's: its XML (with ZATCA's stamp and QR) is the invoice the buyer gets
  const clearedXml = r.clearedInvoice ? new TextDecoder().decode(Uint8Array.from(atob(r.clearedInvoice), (ch) => ch.charCodeAt(0))) : null;
  const clearedQr = clearedXml ? qrOfXml(clearedXml) : null;
  await db.update(s.zatcaDocuments).set({
    status, attempts: z.attempts + 1, http: r.http, warnings: r.warnings, errors: r.errors, submittedAt: new Date(), updatedAt: new Date(),
    ...(clearedXml ? { clearedXml } : {}), ...(clearedQr ? { qr: clearedQr } : {}),
  }).where(eq(s.zatcaDocuments.documentId, documentId));
  return { retry: !accepted && r.retry, message: `ZATCA ${r.http || "unreachable"}: ${r.errors.join("; ") || r.status}`, result: { status, http: r.http } };
}

/** A bill counts as "missing" once a unit that would sign it (its shop's, or the business-wide one) was active. */
export const MISSING_SQL = (businessId: number) => sql`
  d.business_id = ${businessId} and d.type in ('sale', 'sale_return') and d.status = 'final'
  and d.created_at >= coalesce((select min(u.created_at) from zatca_units u where u.business_id = ${businessId} and u.status = 'active'
                                   and (u.location_id is null or u.location_id = d.location_id)), 'infinity'::timestamptz)
  and not exists (select 1 from zatca_documents z where z.document_id = d.id)`;

/** Days before a certificate runs out when Settings › ZATCA and the dashboard start warning. */
export const CERT_WARN_DAYS = 30;

/** The units in use (one per shop that has its own, plus the business-wide one), the shops, and the latest bills — Settings › ZATCA. */
export async function zatcaOverview(businessId: number) {
  const db = await getDb();
  const units = await db.select({ id: s.zatcaUnits.id, locationId: s.zatcaUnits.locationId, shop: s.locations.name, env: s.zatcaUnits.env, status: s.zatcaUnits.status, commonName: s.zatcaUnits.commonName, serialNumber: s.zatcaUnits.serialNumber, orgUnit: s.zatcaUnits.orgUnit, icv: s.zatcaUnits.icv, certExpiresAt: s.zatcaUnits.certExpiresAt, lastError: s.zatcaUnits.lastError, updatedAt: s.zatcaUnits.updatedAt })
    .from(s.zatcaUnits).leftJoin(s.locations, eq(s.locations.id, s.zatcaUnits.locationId))
    .where(and(eq(s.zatcaUnits.businessId, businessId), sql`${s.zatcaUnits.status} <> 'retired'`))
    .orderBy(sql`${s.zatcaUnits.locationId} is not null`, s.locations.name, desc(s.zatcaUnits.id));
  const shops = await db.select({ id: s.locations.id, name: s.locations.name, code: s.locations.code, zatcaAddress: s.locations.zatcaAddress }).from(s.locations)
    .where(and(eq(s.locations.businessId, businessId), isNull(s.locations.deletedAt), eq(s.locations.isActive, true), eq(s.locations.isRentalFleet, false))).orderBy(s.locations.name);
  const counts = await db.execute<{ status: string; n: number }>(sql`select status, count(*)::int as n from zatca_documents where business_id = ${businessId} group by 1`);
  const recent = await db.execute<{ document_id: number; doc_no: string | null; shop: string | null; unit: string | null; kind: string; doc_type: string; icv: number; status: string; errors: string[] | null; warnings: string[] | null; submitted_at: Date | null }>(sql`
    select z.document_id::int, d.doc_no, l.name as shop, u.common_name as unit, z.kind, z.doc_type, z.icv::int, z.status, z.errors, z.warnings, z.submitted_at
      from zatca_documents z join documents d on d.id = z.document_id left join locations l on l.id = d.location_id join zatca_units u on u.id = z.unit_id
     where z.business_id = ${businessId} order by (z.status in ('rejected', 'error', 'pending')) desc, z.created_at desc limit 30`);
  const [missing] = await db.execute<{ n: number }>(sql`select count(*)::int as n from documents d where ${MISSING_SQL(businessId)}`);
  return { units, shops: shops.map((l) => ({ id: l.id, name: l.name, code: l.code, address: shopAddress(l.zatcaAddress) })), counts: Object.fromEntries(counts.map((c) => [c.status, c.n])), recent, missing: missing?.n ?? 0 };
}

/** Units whose certificate runs out within CERT_WARN_DAYS (or already has): the dashboard and Settings › ZATCA warn. */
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
  const rows = await db.execute<{ document_id: number }>(sql`select document_id::int from zatca_documents where business_id = ${businessId} and status in ('pending', 'error', 'rejected')`);
  for (const r of rows) {
    await db.execute(sql`delete from jobs where idempotency_key = ${`zatca:${r.document_id}`} and status in ('done', 'failed')`);
    await db.insert(s.jobs).values({ kind: ZATCA_JOB, class: "light", payload: { documentId: r.document_id }, businessId, priority: 2, maxAttempts: 10, idempotencyKey: `zatca:${r.document_id}` }).onConflictDoNothing();
  }
  return rows.length;
}

export type OnboardInput = { env: ZatcaEnv; otp: string; commonName: string; serialNumber: string; orgUnit: string; invoiceTypes: string; /** the shop this unit signs for; null = the whole business */ locationId: number | null };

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
export async function zatcaOnboard(businessId: number, userId: number, input: OnboardInput) {
  const db = await getDb();
  const [b] = await db.select({ name: s.businesses.name, taxNumber1: s.businesses.taxNumber1, settings: s.businesses.settings, timeZone: s.businesses.timeZone, currencyCode: s.businesses.currencyCode }).from(s.businesses).where(eq(s.businesses.id, businessId));
  const z = zatcaSettings(b!.settings);
  let shop: { zatcaAddress: unknown } | undefined;
  if (input.locationId != null) {
    [shop] = await db.select({ zatcaAddress: s.locations.zatcaAddress }).from(s.locations).where(and(eq(s.locations.id, input.locationId), eq(s.locations.businessId, businessId), isNull(s.locations.deletedAt)));
    if (!shop) throw new AppError("Shop not found", "locationId");
  }
  const a = sellerAddressFor(z, shop?.zatcaAddress);
  const problems = sellerProblems(b!, z, a);
  if (problems.length) throw new AppError(`Fill in first: ${problems.join(", ")}.`);
  const vat = b!.taxNumber1!.trim();
  const key = newPrivateKey();
  const egs: EgsInfo = { commonName: input.commonName, serialNumber: input.serialNumber, orgUnit: input.orgUnit, org: b!.name, vatNumber: vat, invoiceTypes: input.invoiceTypes, address: [a.street, a.building, a.district, a.city, a.postalZone].filter(Boolean).join(", "), industry: z.industry || "Retail" };
  const csr = buildCsr(key, egs, input.env);
  const compliance = await complianceCsid(input.env, csr.forApi, input.otp.trim());
  if ("error" in compliance) throw new AppError(compliance.error, "otp");
  const cert = readCertificate(compliance.token);
  const now = fmt(new Date(), b!.timeZone || "Asia/Riyadh");
  const base = { issueDate: now.date, issueTime: now.time, currency: b!.currencyCode || "SAR", seller: { name: b!.name, vatNumber: vat, crn: z.crn || null, address: { street: a.street, building: a.building, district: a.district, city: a.city, postalZone: a.postalZone } }, paymentCode: "10" };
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
      businessId, locationId: input.locationId, env: input.env, commonName: input.commonName, serialNumber: input.serialNumber, orgUnit: input.orgUnit, invoiceTypes: input.invoiceTypes,
      privateKey: await seal(keyToHex(key)), csr: csr.pem, complianceRequestId: compliance.requestId ?? null, complianceToken: compliance.token, complianceSecret: await seal(compliance.secret),
      productionToken: production.token, productionSecret: await seal(production.secret), certificate: pcert.base64, certExpiresAt: pcert.notAfter,
      status: "active", icv: 0, lastHash: FIRST_PIH,
    });
    await logEvent(tx, { businessId, userId, entity: "zatca", entityId: businessId, action: "onboarded", changes: { env: input.env, commonName: input.commonName, locationId: input.locationId, certExpiresAt: pcert.notAfter } });
  });
  return { env: input.env, certExpiresAt: pcert.notAfter };
}

/** Retire the units of one shop (or the business-wide ones: null) — never another shop's. */
export async function retireUnitsTx(tx: Tx, businessId: number, locationId: number | null) {
  await tx.update(s.zatcaUnits).set({ status: "retired", updatedAt: new Date() })
    .where(and(eq(s.zatcaUnits.businessId, businessId), sql`${s.zatcaUnits.status} <> 'retired'`, locationId == null ? isNull(s.zatcaUnits.locationId) : eq(s.zatcaUnits.locationId, locationId)));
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
