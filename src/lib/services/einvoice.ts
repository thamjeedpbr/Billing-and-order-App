import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { taxWords } from "@/lib/tax-system";
import { stateCode, validGstin } from "@/lib/gst/states";
import { uqcOf } from "@/lib/gst/returns";
import { EINV_BULK_MAX_BYTES, einvoiceBulkFile, einvoiceJson, einvoiceProblems, parseIrpResult, type EinvDoc, type EinvItem, type EinvJson, type EinvTransport, type SupplyType } from "@/lib/gst/einvoice";
import { consignmentValue, ewbBulkFile, ewbByIrnJson, ewbJson, ewbProblems, ewbTime, ewbValidTill } from "@/lib/gst/ewaybill";
import { getDb } from "@/lib/db/client";
import type { Tx } from "./stock";

/**
 * India e-invoice and e-way bill (docs/modules/tax-and-invoice-templates.md §India e-invoice): a final sale or sale
 * return to a GSTIN buyer (or an export / SEZ supply) as the IRP's INV-01 document. India only.
 */

export type EinvoiceSettings = {
  /** Generate e-invoices at all (aggregate turnover above ₹5 crore in any year since 2017-18). */
  enabled: boolean;
  /** Turnover band: decides the 30-day reporting limit (₹10 crore+) and the B2C dynamic QR (₹500 crore+). */
  aato: "5-10" | "10-500" | "500+";
  /** portal = JSON files uploaded on the IRP / EWB portal by hand and the result read back; api = sent by the app. */
  mode: "portal" | "api";
  env: "sandbox" | "production";
  /** The API's address: NIC's own (direct access) or the GSP's (most businesses). */
  apiBase: string; ewbApiBase: string;
  /** API user for this GSTIN (made on the IRP under API registration); the secret and password are sealed. */
  clientId: string; username: string; clientSecretSealed: string; passwordSealed: string;
  /** Queue the IRN for every eligible final bill as it is saved (api mode). */
  auto: boolean;
  /** E-way bills: on, the value above which one is asked for, default transport. */
  ewbEnabled: boolean; ewbLimit: number; ewbDefaultMode: "1" | "2" | "3" | "4";
  ewbTransporterId: string; ewbTransporterName: string;
};
export function einvoiceSettings(settings: unknown): EinvoiceSettings {
  const e = ((settings as Record<string, unknown> | null)?.einvoice ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof e[k] === "string" ? (e[k] as string) : "");
  const limit = Number(e.ewbLimit);
  return {
    enabled: e.enabled === true, aato: (["10-500", "500+"].includes(str("aato")) ? str("aato") : "5-10") as EinvoiceSettings["aato"],
    mode: e.mode === "api" ? "api" : "portal", env: e.env === "production" ? "production" : "sandbox",
    apiBase: str("apiBase"), ewbApiBase: str("ewbApiBase"),
    clientId: str("clientId"), username: str("username"), clientSecretSealed: str("clientSecretSealed"), passwordSealed: str("passwordSealed"),
    auto: e.auto === true,
    ewbEnabled: e.ewbEnabled === true, ewbLimit: Number.isFinite(limit) && limit > 0 ? limit : 50000,
    ewbDefaultMode: (["1", "2", "3", "4"].includes(str("ewbDefaultMode")) ? str("ewbDefaultMode") : "1") as EinvoiceSettings["ewbDefaultMode"],
    ewbTransporterId: str("ewbTransporterId"), ewbTransporterName: str("ewbTransporterName"),
  };
}
/** Days after the invoice date within which the IRP still takes it (₹10 crore+ turnover since 1 Apr 2025), else none. */
export const reportingDays = (s: EinvoiceSettings) => (s.aato === "5-10" ? null : 30);
export const ewbOn = (b: { countryId?: number | null; settings?: unknown } | null | undefined) => !!b && taxWords(b).india && einvoiceSettings(b.settings).ewbEnabled;
export const einvoiceOn = (b: { countryId?: number | null; settings?: unknown } | null | undefined) => !!b && taxWords(b).india && einvoiceSettings(b.settings).enabled;

/** What the bill holds about its e-invoice (documents.meta.einvoice — synced with the bill). */
export type EinvoiceMeta = {
  status: "pending" | "generated" | "cancelled" | "error";
  irn?: string; ackNo?: string; ackDate?: string; signedQr?: string; signedInvoice?: string;
  ewbNo?: string; ewbDate?: string; ewbValidTill?: string;
  errors?: string[]; at?: string; cancelledAt?: string; cancelReason?: string;
  transport?: EinvTransport | null;
};
export const einvoiceMetaOf = (meta: unknown): EinvoiceMeta | null => ((meta as Record<string, unknown> | null)?.einvoice as EinvoiceMeta | undefined) ?? null;

/** The supply type of a buyer, from the contact's GST registration type and whether the bill carries tax. */
export function supplyTypeOf(gstType: string, gstin: string | null, taxed: boolean): SupplyType | null {
  if (gstType === "export") return taxed ? "EXPWP" : "EXPWOP";
  if (gstType === "sez") return validGstin(gstin) ? (taxed ? "SEZWP" : "SEZWOP") : null;
  if (gstType === "deemed_export") return validGstin(gstin) ? "DEXP" : null;
  return validGstin(gstin) ? "B2B" : null; // regular / composition / anyone else with a GSTIN; no GSTIN → B2C, no e-invoice
}

/** A final sale / sale return as the IRP document (pure read). `null` when the bill is not an e-invoice (B2C). */
export async function einvoiceDocOf(tx: Tx, businessId: number, documentId: number, transport?: EinvTransport | null, opts: { forEwb?: boolean } = {}): Promise<EinvDoc | null> {
  const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, businessId)));
  if (!d || !["sale", "sale_return"].includes(d.type)) throw new AppError("Only sales and sale returns are e-invoices");
  if (d.status !== "final") throw new AppError("Only a final bill can be an e-invoice");
  const [b] = await tx.select({ name: s.businesses.name, gstin: s.businesses.taxNumber1, timeZone: s.businesses.timeZone }).from(s.businesses).where(eq(s.businesses.id, businessId));
  const [loc] = d.locationId ? await tx.select().from(s.locations).where(eq(s.locations.id, d.locationId)) : [];
  const [c] = d.contactId ? await tx.select().from(s.contacts).where(eq(s.contacts.id, d.contactId)) : [];
  if ((!c || c.isDefault) && !opts.forEwb) return null;
  const [a] = c ? await tx.select().from(s.contactAddresses).where(eq(s.contactAddresses.contactId, c.id)).orderBy(desc(s.contactAddresses.isDefaultBilling), s.contactAddresses.id).limit(1) : [];
  const rows = await tx.execute<{ name: string; hsn: string | null; unit: string | null; qty: string; price: string; k: string; cgst: string; sgst: string; igst: string; cess: string; rate: string; cess_rate: string }>(sql`
    select coalesce(nullif(dl.description, ''), p.name || case when v.name is not null and v.name <> 'DEFAULT' then ' - ' || v.name else '' end) as name,
      nullif(regexp_replace(coalesce(p.hsn_code, ''), '\\s', '', 'g'), '') as hsn, u.short_name as unit, dl.quantity::text as qty, dl.unit_price_exc::text as price, kf.k::text as k,
      (kf.k * b.cgst)::text as cgst, (kf.k * b.sgst)::text as sgst, (kf.k * b.igst)::text as igst, (kf.k * b.cess)::text as cess,
      (case when b.rate > 0 then b.rate else coalesce(tc.nominal_rate, 0) end)::text as rate, b.cess_rate::text as cess_rate
    from document_lines dl join documents d on d.id = dl.document_id join products p on p.id = dl.product_id
    left join variations v on v.id = dl.variation_id left join units u on u.id = coalesce(dl.unit_id, p.unit_id)
    left join tax_categories tc on tc.id = dl.tax_category_id
    cross join lateral (select case when sl.lt > 0.0001 then least(d.tax_amount / sl.lt, 1) else 1 end as k
      from (select sum(x.quantity * x.unit_tax) as lt from document_lines x where x.document_id = d.id) sl) kf
    cross join lateral (
      select coalesce(sum((e->>'amount')::numeric) filter (where lower(e->>'component') = 'cgst'), 0) as cgst,
        coalesce(sum((e->>'amount')::numeric) filter (where lower(e->>'component') = 'sgst'), 0) as sgst,
        coalesce(sum((e->>'amount')::numeric) filter (where lower(e->>'component') = 'igst'), 0) as igst,
        coalesce(sum((e->>'amount')::numeric) filter (where lower(e->>'component') = 'cess'), 0) as cess,
        coalesce(sum((e->>'rate')::numeric) filter (where lower(e->>'component') in ('cgst', 'sgst', 'igst')), 0) as rate,
        coalesce(sum((e->>'rate')::numeric) filter (where lower(e->>'component') = 'cess'), 0) as cess_rate
      from jsonb_array_elements(case when jsonb_typeof(dl.tax_breakup) = 'array' then dl.tax_breakup else '[]'::jsonb end) e) b
    where dl.document_id = ${documentId} order by dl.line_no`);
  const taxed = new Decimal(d.taxAmount).abs().gt(0.001);
  const gstin = (c?.taxNumber ?? "").trim().toUpperCase() || null;
  const found = c && !c.isDefault ? supplyTypeOf(c.gstType, gstin, taxed) : null;
  if (!found && !opts.forEwb) return null;
  const b2c = !found; // only for the e-way bill: an unregistered buyer, GSTIN "URP"
  const supplyType: SupplyType = found ?? "B2B";
  const exp = supplyType.startsWith("EXP");
  const own = stateCode(loc?.stateCode) ?? stateCode(loc?.state) ?? (validGstin(b!.gstin) ? b!.gstin!.trim().slice(0, 2) : "");
  const buyerState = exp ? "96" : (stateCode(a?.stateCode) ?? stateCode(a?.state) ?? (b2c ? null : gstin!.slice(0, 2)) ?? own);
  const items: EinvItem[] = rows.map((r) => {
    const hsn = r.hsn ?? "";
    const gross = new Decimal(r.qty).times(r.price), taxable = gross.times(r.k);
    return { name: r.name, isService: hsn.startsWith("99"), hsn, qty: r.qty, unit: uqcOf(r.unit, hsn), unitPrice: r.price, gross, discount: gross.minus(taxable), taxable,
      rate: r.rate, igst: r.igst, cgst: r.cgst, sgst: r.sgst, cessRate: r.cess_rate, cess: r.cess };
  });
  // shipping and other charges are whatever the bill adds after its lines; the round-off as stored
  const lineTotal = items.reduce((t, i) => t.plus(new Decimal(i.taxable).toDecimalPlaces(2)).plus(new Decimal(i.igst).plus(i.cgst).plus(i.sgst).plus(i.cess).toDecimalPlaces(2)), new Decimal(0));
  let other = new Decimal(d.grandTotal).minus(lineTotal).minus(d.roundOff);
  let round = new Decimal(d.roundOff);
  if (other.lt(0)) { round = round.plus(other); other = new Decimal(0); }
  const date = (x: Date | string) => new Intl.DateTimeFormat("en-CA", { timeZone: b!.timeZone || "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(x));
  let preceding: EinvDoc["preceding"] = null;
  if (d.type === "sale_return" && d.parentId) {
    const [p] = await tx.select({ docNo: s.documents.docNo, docDate: s.documents.docDate }).from(s.documents).where(eq(s.documents.id, d.parentId));
    if (p?.docNo) preceding = { no: p.docNo, date: date(p.docDate) };
  }
  return {
    type: d.type === "sale_return" ? "CRN" : "INV", supplyType, b2c, no: d.docNo ?? `D${d.id}`, date: date(d.docDate),
    // tax charged as IGST inside our own state (SEZ / deemed exports in-state)
    igstOnIntra: !exp && buyerState === own && items.some((i) => new Decimal(i.igst).gt(0)),
    seller: { gstin: (b!.gstin ?? "").trim().toUpperCase(), legalName: b!.name, addr1: loc?.addressLine1 || loc?.name || "-", addr2: loc?.addressLine2, place: loc?.city || "-", pin: loc?.zipCode ?? "", state: own, phone: loc?.mobile, email: loc?.email },
    buyer: { gstin: exp || b2c ? "URP" : gstin!, legalName: c?.businessName || c?.displayName || "Customer", tradeName: c?.businessName && c.businessName !== c.displayName ? c.displayName : null,
      addr1: a?.line1 || d.deliveryAddress?.line1 || "-", addr2: a?.line2 ?? d.deliveryAddress?.line2, place: a?.city || d.deliveryAddress?.city || "-",
      pin: exp ? "999999" : (a?.zipCode || d.deliveryAddress?.pincode || ""), state: buyerState, pos: buyerState, phone: c?.mobile, email: c?.email },
    items, otherCharges: other, roundOff: round, total: d.grandTotal, preceding,
    export: exp ? { country: (a?.country ?? "").trim().slice(0, 2).toUpperCase() || "US", currency: "INR" } : null,
    ewb: transport ?? null,
  };
}

/** Settings › e-Invoice: bills of the last 30 days that need an IRN, and how many have one. */
export async function einvoiceOverview(businessId: number) {
  const db = await getDb();
  const [r] = await db.execute<{ due: number; done: number; failed: number; ewb: number }>(sql`
    select count(*) filter (where coalesce(d.meta->'einvoice'->>'status', '') not in ('generated', 'cancelled'))::int as due,
           count(*) filter (where d.meta->'einvoice'->>'status' = 'generated')::int as done,
           count(*) filter (where d.meta->'einvoice'->>'status' = 'error')::int as failed,
           count(*) filter (where d.meta->'einvoice'->>'ewbNo' is not null)::int as ewb
      from documents d join contacts c on c.id = d.contact_id
     where d.business_id = ${businessId} and d.type in ('sale', 'sale_return') and d.status = 'final'
       and d.doc_date >= now() - interval '30 days' and not c.is_default
       and (c.tax_number ~ '^[0-9]{2}[A-Z0-9]{13}$' or c.gst_type in ('export', 'sez', 'deemed_export'))`);
  return r ?? { due: 0, done: 0, failed: 0, ewb: 0 };
}

// ── The bill's e-invoice and e-way bill: files for the portals, and what the portals gave back ──────────────────

type Who = { business: { id: number; countryId?: number | null; settings?: unknown; taxNumber1?: string | null; timeZone?: string | null } | null };
const todayIn = (tz: string | null | undefined) => new Intl.DateTimeFormat("en-CA", { timeZone: tz || "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const fileName = (no: string, tail: string) => `${no.replace(/[^\w.-]+/g, "_")}-${tail}.json`;

async function billOf(tx: Tx, businessId: number, documentId: number) {
  const [d] = await tx.select({ id: s.documents.id, type: s.documents.type, status: s.documents.status, docNo: s.documents.docNo, meta: s.documents.meta })
    .from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, businessId)));
  if (!d || !["sale", "sale_return"].includes(d.type)) throw new AppError("Bill not found");
  return d;
}

/** Merge into documents.meta.einvoice (meta is free under the sync guard: the bill syncs with it). */
async function setMeta(tx: Tx, documentId: number, patch: Partial<EinvoiceMeta>) {
  await tx.update(s.documents).set({
    meta: sql`coalesce(${s.documents.meta}, '{}'::jsonb) || jsonb_build_object('einvoice', coalesce(${s.documents.meta}->'einvoice', '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb)`,
    updatedAt: new Date(),
  }).where(eq(s.documents.id, documentId));
}

function mustIndia(who: Who) {
  if (!who.business || !taxWords(who.business).india) throw new AppError("E-invoices and e-way bills are for a business in India on GST.");
}

/** The INV-01 JSON of one bill for the IRP portal, after the same checks the IRP makes. */
export async function einvoiceFileOf(tx: Tx, who: Who, documentId: number): Promise<{ filename: string; json: string }> {
  mustIndia(who);
  const set = einvoiceSettings(who.business!.settings);
  if (!set.enabled) throw new AppError("Turn e-invoicing on in Settings › GST e-invoice & e-way bill.");
  const doc = await einvoiceDocOf(tx, who.business!.id, documentId);
  if (!doc) throw new AppError("This bill is to a customer without a GSTIN — not an e-invoice.");
  const problems = einvoiceProblems(doc, { today: todayIn(who.business!.timeZone), maxAgeDays: reportingDays(set) });
  if (problems.length) throw new AppError(problems.join(" "));
  return { filename: fileName(doc.no, "einvoice"), json: einvoiceBulkFile([einvoiceJson(doc)]) };
}

/** Every bill of the last `days` days that still needs an IRN, as one bulk-upload file; bills with problems are listed, not put in. */
export async function einvoiceBulkOf(tx: Tx, who: Who, days = 30) {
  mustIndia(who);
  const set = einvoiceSettings(who.business!.settings);
  const rows = await tx.execute<{ id: number; doc_no: string | null }>(sql`
    select d.id, d.doc_no from documents d join contacts c on c.id = d.contact_id
     where d.business_id = ${who.business!.id} and d.type in ('sale', 'sale_return') and d.status = 'final'
       and d.doc_date >= now() - make_interval(days => ${days}) and not c.is_default
       and coalesce(d.meta->'einvoice'->>'status', '') not in ('generated', 'cancelled')
       and (c.tax_number ~ '^[0-9]{2}[A-Z0-9]{13}$' or c.gst_type in ('export', 'sez', 'deemed_export'))
     order by d.doc_date, d.id`);
  const docs: EinvJson[] = [], skipped: Array<{ id: number; docNo: string; problems: string[] }> = [];
  const today = todayIn(who.business!.timeZone);
  for (const r of rows) {
    const doc = await einvoiceDocOf(tx, who.business!.id, r.id);
    if (!doc) continue;
    const problems = einvoiceProblems(doc, { today, maxAgeDays: reportingDays(set) });
    if (problems.length) { skipped.push({ id: r.id, docNo: r.doc_no ?? `D${r.id}`, problems }); continue; }
    const j = einvoiceJson(doc);
    if (einvoiceBulkFile([...docs, j]).length > EINV_BULK_MAX_BYTES) break; // the portal takes 2 MB a file
    docs.push(j);
  }
  return { json: einvoiceBulkFile(docs), count: docs.length, skipped };
}

/** The IRN the portal gave (typed or pasted back): the bill now carries it, prints it, and can't be edited or cancelled. */
export async function saveIrn(tx: Tx, who: Who, documentId: number, input: { irn?: string; ackNo?: string; ackDate?: string; signedQr?: string }) {
  mustIndia(who);
  const d = await billOf(tx, who.business!.id, documentId);
  if (d.status !== "final") throw new AppError("Only a final bill gets an IRN");
  const r = parseIrpResult(input);
  if (typeof r === "string") throw new AppError(r, /IRN/.test(r) ? "irn" : /Ack no/.test(r) ? "ackNo" : "ackDate");
  const qr = (input.signedQr ?? "").trim();
  if (qr && !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(qr)) throw new AppError("The signed QR code is the long text from the IRP that has two dots in it", "signedQr");
  const [dup] = await tx.execute<{ id: number }>(sql`select id from documents where business_id = ${who.business!.id} and id <> ${documentId} and meta->'einvoice'->>'irn' = ${r.irn} limit 1`);
  if (dup) throw new AppError("This IRN is already on another bill", "irn");
  await setMeta(tx, documentId, { status: "generated", irn: r.irn, ackNo: r.ackNo, ackDate: r.ackDate, ...(qr ? { signedQr: qr } : {}), errors: [], at: new Date().toISOString() });
  return r;
}

/** The IRN was cancelled on the portal (within 24 hours of the Ack date; after that only a credit note corrects it). */
export async function markIrnCancelled(tx: Tx, who: Who, documentId: number, reason: "1" | "2" | "3" | "4", remark: string) {
  mustIndia(who);
  const d = await billOf(tx, who.business!.id, documentId);
  const m = einvoiceMetaOf(d.meta);
  if (m?.status !== "generated") throw new AppError("This bill has no IRN to cancel");
  if (m.ewbNo) throw new AppError("Cancel the e-way bill first (the IRP refuses to cancel an IRN with an active e-way bill).");
  if (m.ackDate && Date.now() - Date.parse(m.ackDate) > 24 * 3600 * 1000) throw new AppError("An IRN can only be cancelled within 24 hours. Make a credit note (Return items) instead.");
  await setMeta(tx, documentId, { status: "cancelled", cancelledAt: new Date().toISOString(), cancelReason: `${reason}${remark ? ` ${remark.slice(0, 100)}` : ""}` });
}

/** The transport of the goods, kept with the bill for its e-way bill. */
export async function saveTransport(tx: Tx, who: Who, documentId: number, t: EinvTransport) {
  mustIndia(who);
  await billOf(tx, who.business!.id, documentId);
  await setMeta(tx, documentId, { transport: t });
}

/**
 * The e-way bill file for one bill: on the e-invoice portal (Generate EWB by IRN) when the bill has an IRN, otherwise
 * the e-way bill portal's bulk JSON. Checked first; the ₹ limit only warns (the goods may still need one).
 */
export async function ewbFileOf(tx: Tx, who: Who, documentId: number): Promise<{ filename: string; json: string; byIrn: boolean; belowLimit: boolean }> {
  mustIndia(who);
  const set = einvoiceSettings(who.business!.settings);
  if (!set.ewbEnabled) throw new AppError("Turn e-way bills on in Settings › GST e-invoice & e-way bill.");
  const d = await billOf(tx, who.business!.id, documentId);
  const m = einvoiceMetaOf(d.meta);
  const t = m?.transport;
  if (!t) throw new AppError("Fill in the transport details first.");
  const doc = await einvoiceDocOf(tx, who.business!.id, documentId, t, { forEwb: true });
  if (!doc) throw new AppError("This bill can't have an e-way bill.");
  const problems = ewbProblems(doc, todayIn(who.business!.timeZone));
  if (problems.length) throw new AppError(problems.join(" "));
  const belowLimit = consignmentValue(doc).lt(set.ewbLimit);
  if (m?.status === "generated" && m.irn) return { filename: fileName(doc.no, "ewb-by-irn"), json: JSON.stringify(ewbByIrnJson(m.irn, t)), byIrn: true, belowLimit };
  return { filename: fileName(doc.no, "ewaybill"), json: JSON.stringify(ewbBulkFile(doc.seller.gstin, [ewbJson(doc)])), byIrn: false, belowLimit };
}

/** The e-way bill number the portal gave. Valid till is worked out from the distance when not given. */
export async function saveEwb(tx: Tx, who: Who, documentId: number, input: { ewbNo: string; ewbDate?: string; validTill?: string }) {
  mustIndia(who);
  const d = await billOf(tx, who.business!.id, documentId);
  const no = input.ewbNo.replace(/\s/g, "");
  if (!/^\d{12}$|^\d{14}$/.test(no)) throw new AppError("The e-way bill number is 12 digits (14 from 2027)", "ewbNo");
  const at = ewbTime(input.ewbDate) ?? (input.ewbDate ? null : new Date().toISOString());
  if (!at) throw new AppError("The e-way bill date is like 24/11/2026 10:30:00 AM", "ewbDate");
  let till = ewbTime(input.validTill);
  if (input.validTill && !till) throw new AppError("Valid till is like 25/11/2026 11:59:00 PM", "validTill");
  // rule 138(10): a day ends at midnight of the day after the one it was made on, so N days end 23:59 India time N days later
  if (!till) till = ewbValidTill(at, einvoiceMetaOf(d.meta)?.transport?.distance ?? 0);
  await setMeta(tx, documentId, { ewbNo: no, ewbDate: at, ewbValidTill: till });
}

/** The e-way bill was cancelled on the portal (within 24 hours of making it). */
export async function markEwbCancelled(tx: Tx, who: Who, documentId: number) {
  mustIndia(who);
  const d = await billOf(tx, who.business!.id, documentId);
  const m = einvoiceMetaOf(d.meta);
  if (!m?.ewbNo) throw new AppError("This bill has no e-way bill");
  if (m.ewbDate && Date.now() - Date.parse(m.ewbDate) > 24 * 3600 * 1000) throw new AppError("An e-way bill can only be cancelled within 24 hours of making it.");
  await tx.update(s.documents).set({ meta: sql`jsonb_set(${s.documents.meta}, '{einvoice}', (${s.documents.meta}->'einvoice') - 'ewbNo' - 'ewbDate' - 'ewbValidTill')`, updatedAt: new Date() })
    .where(eq(s.documents.id, documentId));
}
