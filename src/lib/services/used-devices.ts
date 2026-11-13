import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { atLocalDate, localDay } from "@/lib/dates";
import { isValidImei, normaliseSerial } from "@/lib/serials";
import { computeLine, computeTotals, insertDocument, refreshPaid, taxContextFor, type LineInput } from "./documents";
import { addCostToLayer, adjustLayerCost, reverseDocumentStock, type Tx } from "./stock";
import { inMyLocations, payPurchaseTx, receivePurchaseTx } from "./purchase-post";
import { createPurchaseReturnTx } from "./return-post";
import { paymentMethodsFor, voidDocumentPayments } from "./sale-post";
import { createExpenseTx } from "./expense-post";
import { countAttachments } from "./attachments";
import { openRegisterFor } from "./register";
import { assertOpenPeriod } from "./period-lock";
import { conditionScore, defaultPrices, GRADES, INCLUDED_ITEMS, suggestGrade, usedDeviceSettings, usedProductName, type UsedDeviceSettings } from "./used-devices-config";
import { businessCountry } from "@/lib/countries";
import { normalizePhone } from "@/lib/phone";
import { displayTimeZone } from "@/lib/format";

/**
 * Used devices (modules/used-devices.md, docs/25 M2): buy a second-hand phone from a walk-in seller, refurbish it,
 * resell it. A used phone is an ordinary serialised stock unit — the buy is a `purchase` document (sub_type
 * `used_buy`, series UD-…) received at once, so stock value, P&L and supplier dues need no extra code. The extra facts
 * (condition, grade, asking price, seller ID) live on `used_device_details` (one row per serial).
 * Not a "use server" file: app/(app)/used-devices/actions.ts wraps these in `action()`.
 */

// ───────────────────────────── input schemas ─────────────────────────────
const optStr = z.preprocess((v) => (typeof v === "string" ? (v.trim() || null) : v ?? null), z.string().max(200).nullable());
const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());
const optMoney = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0, "Cannot be negative").nullable());
const condition = z.record(z.string(), z.boolean().nullable()).default({});
const grade = z.preprocess((v) => (v === "" || v == null ? null : v), z.enum(GRADES).nullable());

export const specFields = {
  model: optStr, storage: optStr, ram: optStr, colour: optStr,
  batteryHealth: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().min(0).max(100, "0–100").nullable()),
  included: z.array(z.enum(INCLUDED_ITEMS)).default([]),
  condition, grade,
  remarks: z.preprocess((v) => (typeof v === "string" ? (v.trim() || null) : v ?? null), z.string().max(2000).nullable()),
  askingPrice: optMoney, minPrice: optMoney,
};

export const buySchema = z.object({
  locationId: z.coerce.number({ message: "Pick a shop" }).int(),
  docDate: z.string().optional(),
  imei: z.string().trim().min(1, "Scan or type the IMEI"),
  imei2: optStr,
  notAPhone: z.boolean().default(false),
  brand: z.string().trim().min(1, "Enter the brand").max(60),
  ...specFields,
  seller: z.object({
    contactId: optInt,
    name: z.string().trim().max(120).default(""),
    mobile: z.string().trim().max(20).default(""),
    address: optStr,
  }),
  idProofType: optStr, idProofNumber: optStr,
  declaration: z.boolean().default(false),
  price: z.coerce.number({ message: "Enter the price paid" }).positive("Enter the price paid"),
  pay: z.object({ amount: z.coerce.number().min(0).default(0), paymentMethodId: optInt, accountId: optInt }).nullable().default(null),
  listed: z.boolean().default(true),
  marginScheme: z.boolean().default(false),
});
export type BuyInput = z.infer<typeof buySchema>;

export const updateDetailsSchema = z.object({ serialId: z.coerce.number().int(), imei2: optStr, ...specFields, marginScheme: z.boolean().optional() });
export const refurbishSchema = z.object({
  serialId: z.coerce.number().int(), amount: z.coerce.number().positive("Enter the amount"), note: z.string().trim().min(1, "Say what was done").max(300),
  /** paid now to an outside repairer: recorded as a capitalised expense (cash out, not counted again in P&L) */
  paidNow: z.boolean().default(false), paymentMethodId: optInt, accountId: optInt, paidTo: optStr,
});
/**
 * Back to the seller: `refundAmount` is what the seller hands back now (0 … what we paid them). The rest of what we paid
 * either stays owed by the seller (`owed`, their open credit) or is written off (`write_off`: the debit note is reduced).
 */
export const returnSchema = z.object({
  serialId: z.coerce.number().int(), reason: optStr,
  refundAmount: z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(0, "Cannot be negative")).default(0),
  rest: z.enum(["owed", "write_off"]).default("owed"),
  paymentMethodId: optInt, accountId: optInt,
});
export const paySellerSchema = z.object({ serialId: z.coerce.number().int(), amount: z.coerce.number().positive("Enter the amount"), paymentMethodId: z.coerce.number({ message: "Pick how the seller was paid" }).int(), accountId: optInt, referenceNo: optStr });
export const editPriceSchema = z.object({ serialId: z.coerce.number().int(), price: z.coerce.number().positive("Enter the price paid") });

// ───────────────────────────── helpers ─────────────────────────────
export const settingsOf = (session: Session): UsedDeviceSettings => usedDeviceSettings(session.business!.settings);
const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
const s4 = (v: Decimal) => v.toDecimalPlaces(4).toFixed(4);
const IN_HAND = ["in_stock", "held", "in_repair", "rented", "in_transit", "damaged", "under_maintenance", "lost"];
const STATUS_WORD: Record<string, string> = { in_stock: "in stock", held: "kept for a customer", in_repair: "in repair", rented: "out on rent", in_transit: "on its way to another shop", damaged: "marked damaged", under_maintenance: "under maintenance", lost: "marked lost" };

export type ImeiCheck = {
  number: string;
  /** passes the 15-digit Luhn check (always true when "Not a phone") */
  valid: boolean;
  /** saving is refused: the phone is already with us */
  blocked: string | null;
  /** we sold this phone before — allowed, shown as a note */
  soldBefore: { at: string | null; docNo: string | null; docId: number | null; customer: string | null } | null;
};

/** Duplicate check across the business (IMEI 1 or IMEI 2 of any unit) + the Luhn check for phones. Read-only. */
export async function checkImeiTx(tx: Tx, businessId: number, raw: string, notAPhone = false): Promise<ImeiCheck> {
  const n = normaliseSerial(raw);
  const valid = notAPhone ? n.length >= 4 : isValidImei(n);
  const out: ImeiCheck = { number: n, valid, blocked: null, soldBefore: null };
  if (n.length < 4) return out;
  const rows = await tx.execute<{ status: string; location: string | null; sold_at: string | null; doc_no: string | null; doc_id: number | null; customer: string | null }>(sql`
    select ps.status, l.name as location, ps.sold_at::text as sold_at, d.doc_no, d.id::int as doc_id, c.display_name as customer
      from product_serials ps
      left join locations l on l.id = ps.location_id
      left join document_lines dl on dl.id = ps.sale_line_id
      left join documents d on d.id = dl.document_id
      left join contacts c on c.id = d.contact_id
     where ps.business_id = ${businessId} and (ps.serial_number = ${n} or ps.serial_2 = ${n})`);
  for (const r of rows) {
    if (IN_HAND.includes(r.status)) { out.blocked = `This IMEI is already ${STATUS_WORD[r.status] ?? r.status}${r.status === "in_stock" && r.location ? ` at ${r.location}` : ""}`; break; }
    if (r.status === "sold") out.soldBefore = { at: r.sold_at, docNo: r.doc_no, docId: r.doc_id, customer: r.customer };
  }
  return out;
}

/** A walk-in seller: the picked contact, the contact with this mobile, or a new one. A customer becomes "both". */
async function resolveSeller(tx: Tx, session: Session, seller: BuyInput["seller"]) {
  const bid = session.business!.id;
  let c: { id: number; kind: string; displayName: string; mobile: string; taxNumber: string | null } | undefined;
  const cols = { id: s.contacts.id, kind: s.contacts.kind, displayName: s.contacts.displayName, mobile: s.contacts.mobile, taxNumber: s.contacts.taxNumber };
  if (seller.contactId) {
    [c] = await tx.select(cols).from(s.contacts).where(and(eq(s.contacts.id, seller.contactId), eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isDefault, false)));
    if (!c) throw new AppError("Seller not found", "seller.contactId");
  } else {
    // stored like every contact's mobile: national digits at home, +E.164 for another country (docs/06 §17)
    const ph = normalizePhone(seller.mobile, businessCountry(session.business), { required: true, label: "The seller's mobile" });
    if (!ph.ok) throw new AppError(ph.message, "seller.mobile");
    const mobile = ph.value!;
    [c] = await tx.select(cols).from(s.contacts).where(and(eq(s.contacts.businessId, bid), eq(s.contacts.mobile, mobile), isNull(s.contacts.deletedAt), eq(s.contacts.isDefault, false))).orderBy(s.contacts.id).limit(1);
    if (!c) {
      if (!seller.name) throw new AppError("Enter the seller's name", "seller.name");
      const [row] = await tx.insert(s.contacts).values({ businessId: bid, kind: "supplier", firstName: seller.name, displayName: seller.name, mobile, notes: seller.address, createdBy: session.user.id }).returning(cols);
      await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "contact", entityId: row!.id, action: "created", changes: { from: "used_buy" } });
      return row!;
    }
  }
  if (c.kind === "customer") {
    await tx.update(s.contacts).set({ kind: "both", updatedAt: new Date() }).where(eq(s.contacts.id, c.id));
    c = { ...c, kind: "both" };
  }
  return c;
}

/** The used product for this phone (made on first buy): "Used mobile – Apple" (generic) or "Apple iPhone 13 128GB – Used". */
export async function usedProductFor(tx: Tx, businessId: number, settings: UsedDeviceSettings, brand: string, model: string | null, storage: string | null) {
  const name = usedProductName(settings.productStyle, brand, model, storage);
  const [hit] = await tx.select({ productId: s.products.id, variationId: s.variations.id, serial: s.products.enableSerialNumbers }).from(s.products)
    .innerJoin(s.variations, and(eq(s.variations.productId, s.products.id), isNull(s.variations.deletedAt)))
    .where(and(eq(s.products.businessId, businessId), eq(s.products.isUsed, true), sql`lower(${s.products.name}) = lower(${name})`, isNull(s.products.deletedAt))).orderBy(s.variations.id).limit(1);
  if (hit) {
    if (!hit.serial) await tx.update(s.products).set({ enableSerialNumbers: true, manageStock: true }).where(eq(s.products.id, hit.productId));
    return { productId: hit.productId, variationId: hit.variationId, name };
  }
  let [unit] = await tx.select({ id: s.units.id }).from(s.units).where(and(eq(s.units.businessId, businessId), isNull(s.units.deletedAt))).orderBy(s.units.id).limit(1);
  if (!unit) [unit] = await tx.insert(s.units).values({ businessId, name: "Piece", shortName: "pc", allowDecimal: false }).returning({ id: s.units.id });
  let [b] = await tx.select({ id: s.brands.id }).from(s.brands).where(and(eq(s.brands.businessId, businessId), sql`lower(${s.brands.name}) = lower(${brand.trim()})`, isNull(s.brands.deletedAt))).limit(1);
  if (!b) [b] = await tx.insert(s.brands).values({ businessId, name: brand.trim() }).returning({ id: s.brands.id });
  let warrantyId: number | null = null;
  if (settings.warrantyDays > 0) {
    const wName = `${settings.warrantyDays} days checking warranty`;
    const [w] = await tx.execute<{ id: number }>(sql`select id from warranties where business_id = ${businessId} and name = ${wName} limit 1`);
    warrantyId = w ? Number(w.id) : Number((await tx.execute<{ id: number }>(sql`insert into warranties (business_id, name, duration, duration_unit) values (${businessId}, ${wName}, ${settings.warrantyDays}, 'days') returning id`))[0]!.id);
  }
  const base = `USED-${name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toUpperCase().slice(0, 32)}`;
  let sku = base;
  for (let i = 2; (await tx.select({ id: s.products.id }).from(s.products).where(and(eq(s.products.businessId, businessId), eq(s.products.sku, sku), isNull(s.products.deletedAt))).limit(1)).length; i++) sku = `${base}-${i}`;
  const [p] = await tx.insert(s.products).values({ businessId, name, sku, unitId: unit!.id, brandId: b!.id, type: "single", manageStock: true, enableSerialNumbers: true, isUsed: true, taxMode: "inclusive", warrantyId, isActive: true, notForSelling: false }).returning({ id: s.products.id });
  const [v] = await tx.insert(s.variations).values({ businessId, productId: p!.id, name: "DEFAULT", sku, sellPriceInc: "0", sellPriceExc: "0", purchasePriceExc: "0", purchasePriceInc: "0", profitPercent: "0", isActive: true }).returning({ id: s.variations.id });
  return { productId: p!.id, variationId: v!.id, name };
}

type DeviceRow = {
  serial_id: number; serial_number: string; serial_2: string | null; status: string; layer_id: number | null; location_id: number | null; unit_cost: string | null;
  margin_scheme: boolean; product_id: number; variation_id: number; purchase_document_id: number; seller_contact_id: number;
  buy_price: string; refurbish_cost: string; asking_price: string | null; min_price: string | null; listed: boolean;
};
/** One used phone of this business, row-locked (details + its serial). */
async function lockDevice(tx: Tx, session: Session, serialId: number): Promise<DeviceRow> {
  const [r] = await tx.execute<DeviceRow>(sql`
    select ps.id::int as serial_id, ps.serial_number, ps.serial_2, ps.status, ps.layer_id::int as layer_id, ps.location_id::int as location_id, ps.unit_cost::text as unit_cost,
           ps.margin_scheme, ps.product_id::int as product_id, ps.variation_id::int as variation_id,
           u.purchase_document_id::int as purchase_document_id, u.seller_contact_id::int as seller_contact_id,
           u.buy_price::text as buy_price, u.refurbish_cost::text as refurbish_cost, u.asking_price::text as asking_price, u.min_price::text as min_price, u.listed
      from used_device_details u join product_serials ps on ps.id = u.serial_id
     where u.serial_id = ${serialId} and u.business_id = ${session.business!.id} and ps.business_id = ${session.business!.id}
     for update of u, ps`);
  if (!r || !inMyLocations(session, r.location_id)) throw new AppError("Phone not found");
  return r;
}

// ───────────────────────────── buy ─────────────────────────────
/** `listPending`: "list for sale" was ticked but the seller's ID-proof photo is required first — the screen uploads it, then lists. */
export type BuyResult = { serialId: number; purchaseId: number; docNo: string | null; warning: string | null; listPending: boolean };

/**
 * One save, one transaction (modules/used-devices.md §1): the seller contact (new or upgraded to "both"), the
 * `used_buy` purchase with one line (qty 1, the price, the IMEI), received at once (serial + qty-1 layer at the price
 * paid), the details row, and the payment to the seller allocated to the purchase. Anything fails → nothing is saved.
 */
export async function buyDeviceTx(tx: Tx, session: Session, input: BuyInput): Promise<BuyResult> {
  const bid = session.business!.id;
  const settings = settingsOf(session);
  if (!session.locationIds.includes(input.locationId) && !can(session, "location.access_all")) throw new AppError("No access to this shop", "locationId");

  // IMEI: Luhn for phones, never twice in stock; sold before = allowed with a note
  const chk = await checkImeiTx(tx, bid, input.imei, input.notAPhone);
  if (!input.notAPhone && !chk.valid) throw new AppError("Not a valid IMEI — 15 digits with a correct check digit. Tick “Not a phone” for a tablet / laptop serial.", "imei");
  if (!chk.valid) throw new AppError("Enter the serial number", "imei");
  if (chk.blocked) throw new AppError(chk.blocked, "imei");
  const imei2 = input.imei2 ? normaliseSerial(input.imei2) : null;
  if (imei2) {
    if (imei2 === chk.number) throw new AppError("IMEI 2 is the same as IMEI 1", "imei2");
    if (!input.notAPhone && !isValidImei(imei2)) throw new AppError("Not a valid IMEI", "imei2");
    const c2 = await checkImeiTx(tx, bid, imei2, true);
    if (c2.blocked) throw new AppError(c2.blocked.replace("This IMEI", "IMEI 2"), "imei2");
  }
  if (settings.idRequired && (!input.idProofType || !input.idProofNumber)) throw new AppError("Enter the seller's ID proof type and number", "idProofNumber");
  if (!input.declaration) throw new AppError("The seller must accept the declaration", "declaration");
  if (input.minPrice != null && input.askingPrice != null && input.minPrice > input.askingPrice) throw new AppError("Minimum price is above the asking price", "minPrice");

  const seller = await resolveSeller(tx, session, input.seller);
  const product = await usedProductFor(tx, bid, settings, input.brand, input.model, input.storage);

  // the purchase — built like purchase-post.ts buildPurchase, without the supplier's-bill-no. rule (a walk-in seller has none)
  const docDate = input.docDate || localDay(new Date(), session.business!.timeZone);
  const ctx = await taxContextFor(tx, bid, input.locationId, seller.id, docDate);
  const line = await computeLine(tx, ctx, { variationId: product.variationId, quantity: 1, unitPrice: input.price, priceMode: "inclusive", taxCategoryId: null, description: null } as LineInput, 1);
  const totals = computeTotals([line], { discountType: null, discountValue: 0, shippingCharges: 0, otherCharges: [] });
  const score = conditionScore(settings.questions, input.condition);
  const g = input.grade ?? suggestGrade(settings.grades, score);
  const snapshot = {
    imei: chk.number, imei2, brand: input.brand.trim(), model: input.model, storage: input.storage, colour: input.colour,
    sellerName: seller.displayName, sellerMobile: seller.mobile, sellerAddress: input.seller.address,
    idProofType: input.idProofType, idProofNumber: input.idProofNumber, grade: g, declaration: settings.declarationText,
  };
  const doc = await insertDocument(tx, session, {
    type: "purchase", status: "ordered", docType: "used_buy", lines: [line], totals,
    header: { locationId: input.locationId, contactId: seller.id, docDate: atLocalDate(docDate, session.business!.timeZone), subType: "used_buy", notes: input.remarks, meta: { usedDevice: snapshot } },
  });
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "purchase", entityId: doc.id, action: "created", changes: { docNo: doc.docNo, grandTotal: totals.grandTotal, from: "used_buy", imei: chk.number } });
  await receivePurchaseTx(tx, session, { id: doc.id, receivedAt: docDate, lines: [{ lineId: doc.lineIds[0]!, quantity: 1, unitCost: null, lotNumber: null, mfgDate: null, expiryDate: null, updateSellPrice: null, serials: [chk.number] }] });

  const [serial] = await tx.select({ id: s.productSerials.id }).from(s.productSerials).where(and(eq(s.productSerials.businessId, bid), eq(s.productSerials.serialNumber, chk.number)));
  if (!serial) throw new Error("used_buy: serial not created");
  await tx.update(s.productSerials).set({ serial2: imei2, marginScheme: input.marginScheme, updatedAt: new Date() }).where(eq(s.productSerials.id, serial.id));

  const prices = defaultPrices(input.price, settings);
  const details = {
    businessId: bid, purchaseDocumentId: doc.id, sellerContactId: seller.id,
    model: input.model, storage: input.storage, ram: input.ram, colour: input.colour, batteryHealth: input.batteryHealth,
    included: input.included, condition: input.condition, conditionScore: score, grade: g, remarks: input.remarks,
    buyPrice: s4(D(input.price)), refurbishCost: "0", askingPrice: s4(D(input.askingPrice ?? prices.asking)), minPrice: s4(D(input.minPrice ?? prices.min)),
    // the ID-proof photo can only be attached once the phone exists: listed after it is uploaded (setListedTx checks it)
    listed: input.listed && !settings.idRequired, idProofType: input.idProofType, idProofNumber: input.idProofNumber, declarationAccepted: input.declaration,
    createdBy: session.user.id,
  };
  // bought back after we sold it: the same serial row comes back, so its details are replaced (the old buy keeps its snapshot in documents.meta)
  await tx.insert(s.usedDeviceDetails).values({ serialId: serial.id, ...details })
    .onConflictDoUpdate({ target: s.usedDeviceDetails.serialId, set: { ...details, createdAt: new Date(), updatedAt: null } });

  const amount = Decimal.min(D(input.pay?.amount), D(totals.grandTotal)).toDecimalPlaces(2);
  if (amount.gt(0)) {
    if (!input.pay?.paymentMethodId) throw new AppError("Pick how the seller was paid", "pay.paymentMethodId");
    const [pm] = await tx.select({ ok: s.paymentMethods.allowedInPurchase }).from(s.paymentMethods).where(and(eq(s.paymentMethods.id, input.pay.paymentMethodId), eq(s.paymentMethods.businessId, bid)));
    if (pm && !pm.ok) throw new AppError("This payment method isn't used for paying suppliers — pick another", "pay.paymentMethodId");
    const reg = await openRegisterFor(tx, session.user.id);
    await payPurchaseTx(tx, session, doc.id, { amount: amount.toNumber(), paymentMethodId: input.pay.paymentMethodId, accountId: input.pay.accountId, referenceNo: null, paidAt: docDate, note: `Used phone ${chk.number}`, registerId: reg?.id ?? null });
  }
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "used_device", entityId: serial.id, action: "bought", changes: { purchase: doc.id, price: input.price } });
  const sold = chk.soldBefore;
  const warning = sold ? `We sold this phone before${sold.at ? ` on ${new Date(sold.at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: displayTimeZone() })}` : ""}${sold.docNo ? ` (${sold.docNo})` : ""}${sold.customer ? ` to ${sold.customer}` : ""}` : null;
  return { serialId: serial.id, purchaseId: doc.id, docNo: doc.docNo, warning, listPending: input.listed && settings.idRequired };
}

// ───────────────────────────── edit / list ─────────────────────────────
export async function updateDetailsTx(tx: Tx, session: Session, input: z.infer<typeof updateDetailsSchema>) {
  const d = await lockDevice(tx, session, input.serialId);
  const settings = settingsOf(session);
  if (input.minPrice != null && input.askingPrice != null && input.minPrice > input.askingPrice) throw new AppError("Minimum price is above the asking price", "minPrice");
  const imei2 = input.imei2 ? normaliseSerial(input.imei2) : null;
  if (imei2 && imei2 !== d.serial_2) {
    if (imei2 === d.serial_number) throw new AppError("IMEI 2 is the same as IMEI 1", "imei2");
    const c2 = await checkImeiTx(tx, session.business!.id, imei2, true);
    if (c2.blocked || c2.soldBefore) throw new AppError("This IMEI belongs to another unit", "imei2");
  }
  const score = conditionScore(settings.questions, input.condition);
  await tx.update(s.usedDeviceDetails).set({
    model: input.model, storage: input.storage, ram: input.ram, colour: input.colour, batteryHealth: input.batteryHealth, included: input.included,
    condition: input.condition, conditionScore: score, grade: input.grade ?? suggestGrade(settings.grades, score), remarks: input.remarks,
    askingPrice: input.askingPrice != null ? s4(D(input.askingPrice)) : null, minPrice: input.minPrice != null ? s4(D(input.minPrice)) : null, updatedAt: new Date(),
  }).where(eq(s.usedDeviceDetails.serialId, d.serial_id));
  await tx.update(s.productSerials).set({ serial2: imei2, ...(input.marginScheme !== undefined && d.status !== "sold" ? { marginScheme: input.marginScheme } : {}), updatedAt: new Date() }).where(eq(s.productSerials.id, d.serial_id));
  await tx.insert(s.auditLogs).values({ businessId: session.business!.id, userId: session.user.id, entity: "used_device", entityId: d.serial_id, action: "updated" });
  return { serialId: d.serial_id };
}

export async function setListedTx(tx: Tx, session: Session, serialId: number, listed: boolean) {
  const d = await lockDevice(tx, session, serialId);
  if (listed && d.status !== "in_stock") throw new AppError("Only a phone in stock can be listed for sale");
  if (listed && settingsOf(session).idRequired && !(await countAttachments(tx, session.business!.id, "used_device", d.serial_id, "id_proof")))
    throw new AppError("Save a photo of the seller's ID proof first (Photos › ID proof) — Settings › Used devices requires it");
  await tx.update(s.usedDeviceDetails).set({ listed, updatedAt: new Date() }).where(eq(s.usedDeviceDetails.serialId, d.serial_id));
  await tx.insert(s.productSerialEvents).values({ businessId: session.business!.id, serialId: d.serial_id, event: listed ? "listed" : "unlisted", fromStatus: d.status, toStatus: d.status, locationId: d.location_id, userId: session.user.id });
  return { serialId: d.serial_id, listed };
}

/** Refurbish without Repair (§4): the amount goes onto this phone's stock layer and its refurbish total. */
export async function addRefurbishCostTx(tx: Tx, session: Session, input: z.infer<typeof refurbishSchema>) {
  const d = await lockDevice(tx, session, input.serialId);
  if (d.status !== "in_stock" && d.status !== "in_repair") throw new AppError("This phone is no longer with us — its cost can't change");
  if (!d.layer_id) throw new AppError("This phone has no stock batch");
  const amount = D(input.amount).toDecimalPlaces(2);
  await addCostToLayer(tx, { businessId: session.business!.id, layerId: d.layer_id, amount, documentId: d.purchase_document_id, userId: session.user.id, note: `Refurbish +${amount.toFixed(2)}: ${input.note}` });
  await tx.update(s.usedDeviceDetails).set({ refurbishCost: sql`${s.usedDeviceDetails.refurbishCost} + ${s4(amount)}`, updatedAt: new Date() }).where(eq(s.usedDeviceDetails.serialId, d.serial_id));
  // cash side: an outside repairer paid now → an expense in category "Refurbish", marked capitalised (its cost is in the
  // phone's stock cost, so the P&L counts it once, as cost of goods when the phone sells)
  let expense: { id: number; docNo: string | null } | null = null;
  if (input.paidNow) {
    if (!input.paymentMethodId) throw new AppError("Pick how it was paid", "paymentMethodId");
    if (!d.location_id) throw new AppError("This phone has no shop");
    const e = await createExpenseTx(tx, session, {
      expenseCategoryId: await refurbishCategory(tx, session), locationId: d.location_id, docDate: localDay(new Date(), session.business!.timeZone),
      amount: amount.toNumber(), taxAmount: 0, contactId: null, expenseForUserId: null, referenceNo: null,
      notes: `Refurbish ${d.serial_number}: ${input.note}${input.paidTo ? ` — paid to ${input.paidTo}` : ""}`,
      payNow: true, paymentMethodId: input.paymentMethodId, accountId: input.accountId, paymentRef: null,
      meta: { capitalised: true, usedDeviceSerialId: d.serial_id },
    });
    expense = { id: e.id, docNo: e.docNo };
  }
  await tx.insert(s.auditLogs).values({ businessId: session.business!.id, userId: session.user.id, entity: "used_device", entityId: d.serial_id, action: "refurbish_cost", changes: { amount: amount.toFixed(2), note: input.note, paidNow: input.paidNow, paidTo: input.paidTo, expense: expense?.id ?? null } });
  return { serialId: d.serial_id, expense };
}

/** The expense category for refurbish paid in cash ("Refurbish (phone cost)"), made on first use. */
async function refurbishCategory(tx: Tx, session: Session) {
  const bid = session.business!.id; const name = "Refurbish (phone cost)";
  const [c] = await tx.select({ id: s.expenseCategories.id }).from(s.expenseCategories).where(and(eq(s.expenseCategories.businessId, bid), eq(s.expenseCategories.name, name), isNull(s.expenseCategories.deletedAt))).limit(1);
  if (c) return c.id;
  const [n] = await tx.insert(s.expenseCategories).values({ businessId: bid, name, code: "REFURB" }).returning({ id: s.expenseCategories.id });
  return n!.id;
}

/**
 * Back to the seller (§6): a purchase return (debit note) of the used_buy with this serial — the serial becomes
 * `returned`. The note first clears what we still owe on the buy; of what we already paid, the seller hands back
 * `refundAmount` now, and the rest stays owed by them or is written off (the debit note is reduced by it, so the loss
 * shows in purchases net).
 */
export async function returnToSellerTx(tx: Tx, session: Session, input: z.infer<typeof returnSchema>) {
  const bid = session.business!.id;
  const d = await lockDevice(tx, session, input.serialId);
  if (d.status !== "in_stock") throw new AppError(d.status === "in_repair" ? "The phone is in repair — finish the job first" : "Only a phone in stock can go back to the seller");
  const [doc] = await tx.select({ paidTotal: s.documents.paidTotal, locationId: s.documents.locationId, contactId: s.documents.contactId }).from(s.documents).where(and(eq(s.documents.id, d.purchase_document_id), eq(s.documents.businessId, bid))).for("update");
  if (!doc) throw new AppError("The buy was not found");
  const paid = D(doc.paidTotal);
  const refund = D(input.refundAmount).toDecimalPlaces(2);
  if (refund.gt(paid.plus(0.005))) throw new AppError(`The seller was paid ${paid.toFixed(2)} — they can't refund more`, "refundAmount");
  const [method] = refund.gt(0) ? await paymentMethodsFor(tx, bid, [{ paymentMethodId: input.paymentMethodId ?? 0, accountId: input.accountId, amount: 1, referenceNo: null, tendered: null }]) : [];
  if (refund.gt(0) && (!input.paymentMethodId || method?.kind === "credit")) throw new AppError("Pick how the money came back", "paymentMethodId");
  const [line] = await tx.select({ id: s.documentLines.id }).from(s.documentLines).where(eq(s.documentLines.documentId, d.purchase_document_id)).orderBy(s.documentLines.lineNo).limit(1);
  if (!line) throw new AppError("The buy has no line");
  const today = localDay(new Date(), session.business!.timeZone);
  const ret = await createPurchaseReturnTx(tx, session, {
    purchaseId: d.purchase_document_id, docDate: today, referenceNo: null, notes: input.reason ?? "Returned to seller",
    lines: [{ lineId: line.id, quantity: 1, note: null, serials: [d.serial_number] }],
    refundNow: false, paymentMethodId: null, accountId: null,
  });
  const writeOff = input.rest === "write_off" ? Decimal.max(paid.minus(refund), 0) : new Decimal(0);
  if (writeOff.gt(0.004)) {
    await tx.execute(sql`update documents set discount_type = 'fixed', discount_value = discount_amount + ${s4(writeOff)}, discount_amount = discount_amount + ${s4(writeOff)},
      grand_total = grand_total - ${s4(writeOff)}, meta = meta || ${JSON.stringify({ writtenOff: writeOff.toFixed(2) })}::jsonb, updated_at = now() where id = ${ret.id}`);
  }
  if (refund.gt(0)) {
    const reg = await openRegisterFor(tx, session.user.id);
    const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: doc.locationId, contactId: doc.contactId, direction: "in", paymentMethodId: input.paymentMethodId!, accountId: input.accountId ?? method?.defaultAccountId ?? null, cashRegisterId: reg?.id ?? null, amount: s4(refund), paidAt: new Date(), isRefund: true, note: `Refund for ${ret.docNo ?? "return"} (used phone ${d.serial_number})`, createdBy: session.user.id }).returning({ id: s.payments.id });
    await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: ret.id, amount: s4(refund) });
  }
  await refreshPaid(tx, ret.id);
  await tx.update(s.usedDeviceDetails).set({ listed: false, updatedAt: new Date() }).where(eq(s.usedDeviceDetails.serialId, d.serial_id));
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "used_device", entityId: d.serial_id, action: "returned_to_seller", changes: { returnId: ret.id, refund: refund.toFixed(2), writtenOff: writeOff.toFixed(2), stillOwed: Decimal.max(paid.minus(refund).minus(writeOff), 0).toFixed(2) } });
  return { serialId: d.serial_id, returnId: ret.id, docNo: ret.docNo, refunded: refund.toFixed(2), writtenOff: writeOff.toFixed(2), sellerOwes: Decimal.max(paid.minus(refund).minus(writeOff), 0).toFixed(2) };
}

/** Pay the seller what is still due on the buy (bought "pay later"). */
export async function paySellerTx(tx: Tx, session: Session, input: z.infer<typeof paySellerSchema>) {
  const bid = session.business!.id;
  const d = await lockDevice(tx, session, input.serialId);
  const [doc] = await tx.select({ grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal, status: s.documents.status }).from(s.documents).where(and(eq(s.documents.id, d.purchase_document_id), eq(s.documents.businessId, bid)));
  if (!doc || doc.status === "cancelled") throw new AppError("The buy is cancelled");
  const due = D(doc.grandTotal).minus(doc.paidTotal);
  if (due.lte(0.005)) throw new AppError("The seller is already paid in full");
  const amount = Decimal.min(D(input.amount), due).toDecimalPlaces(2);
  const [pm] = await tx.select({ ok: s.paymentMethods.allowedInPurchase, kind: s.paymentMethods.kind }).from(s.paymentMethods).where(and(eq(s.paymentMethods.id, input.paymentMethodId), eq(s.paymentMethods.businessId, bid)));
  if (!pm || pm.kind === "credit") throw new AppError("Pick how the seller was paid", "paymentMethodId");
  if (!pm.ok) throw new AppError("This payment method isn't used for paying suppliers — pick another", "paymentMethodId");
  const reg = await openRegisterFor(tx, session.user.id);
  await payPurchaseTx(tx, session, d.purchase_document_id, { amount: amount.toNumber(), paymentMethodId: input.paymentMethodId, accountId: input.accountId, referenceNo: input.referenceNo, paidAt: localDay(new Date(), session.business!.timeZone), note: `Used phone ${d.serial_number}`, registerId: reg?.id ?? null });
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "used_device", entityId: d.serial_id, action: "seller_paid", changes: { amount: amount.toFixed(2) } });
  return { serialId: d.serial_id, paid: amount.toFixed(2), due: due.minus(amount).toFixed(2) };
}

/**
 * Cancel a buy (dangerous, `used_devices.cancel_buy`): only while the phone is in stock with no refurbish cost and
 * nothing returned. Stock is reversed (the serial goes `void`), the seller's payment made for this buy alone is voided
 * (the money came back), and the purchase is cancelled.
 */
export async function cancelBuyTx(tx: Tx, session: Session, serialId: number, reason: string | null) {
  const bid = session.business!.id;
  const d = await lockDevice(tx, session, serialId);
  if (d.status !== "in_stock") throw new AppError("Only a phone still in stock can be cancelled — use Return to seller");
  if (D(d.refurbish_cost).gt(0)) throw new AppError("Refurbish cost was added to this phone — use Return to seller instead of cancelling");
  const [doc] = await tx.select().from(s.documents).where(and(eq(s.documents.id, d.purchase_document_id), eq(s.documents.businessId, bid), eq(s.documents.type, "purchase"))).for("update");
  if (!doc || doc.status === "cancelled") throw new AppError("Already cancelled");
  const [ret] = await tx.execute<{ n: number }>(sql`select count(*)::int as n from documents where parent_id = ${doc.id} and type = 'purchase_return' and status = 'final'`);
  if (ret && ret.n > 0) throw new AppError("This buy has a return — cancel the return first");
  await assertOpenPeriod(tx, bid, doc.docDate);
  await reverseDocumentStock(tx, doc.id, { businessId: bid, createdBy: session.user.id });
  await tx.update(s.documentLines).set({ quantityReceived: null }).where(eq(s.documentLines.documentId, doc.id));
  const voided = await voidDocumentPayments(tx, doc.id);
  await tx.update(s.documents).set({ status: "cancelled", finalisedAt: null, cancelledAt: new Date(), cancelledReason: reason, paidTotal: "0", paymentStatus: "due", updatedAt: new Date() }).where(eq(s.documents.id, doc.id));
  await refreshPaid(tx, doc.id);
  await tx.update(s.usedDeviceDetails).set({ listed: false, updatedAt: new Date() }).where(eq(s.usedDeviceDetails.serialId, d.serial_id));
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "purchase", entityId: doc.id, action: "cancelled", changes: { reason, from: "used_buy", paymentVoided: voided } });
  return { serialId: d.serial_id, paymentVoided: voided };
}

/**
 * Change the price paid while the phone is unsold (§Money rules): the buy line and totals, the qty-1 layer's cost and
 * the serial's cost move by the difference. Refused once more was paid to the seller than the new price.
 */
export async function editBuyPriceTx(tx: Tx, session: Session, input: z.infer<typeof editPriceSchema>) {
  const bid = session.business!.id;
  const d = await lockDevice(tx, session, input.serialId);
  if (d.status !== "in_stock" && d.status !== "in_repair") throw new AppError("The price paid can't change once the phone has been sold or returned");
  if (!d.layer_id) throw new AppError("This phone has no stock batch");
  const [doc] = await tx.select().from(s.documents).where(and(eq(s.documents.id, d.purchase_document_id), eq(s.documents.businessId, bid))).for("update");
  if (!doc || doc.status === "cancelled") throw new AppError("The buy is cancelled");
  await assertOpenPeriod(tx, bid, doc.docDate);
  const delta = D(input.price).minus(d.buy_price);
  if (delta.abs().lt(0.005)) return { serialId: d.serial_id };
  const [layer] = await tx.execute<{ qty_remaining: string; qty_in: string; unit_cost: string }>(sql`select qty_remaining, qty_in, unit_cost from stock_layers where id = ${d.layer_id} and business_id = ${bid} for update`);
  if (!layer || !D(layer.qty_remaining).eq(1) || !D(layer.qty_in).eq(1)) throw new AppError("This phone's stock batch has changed — its price can't be edited");
  const newCost = D(layer.unit_cost).plus(delta);
  if (newCost.lt(0)) throw new AppError("The cost would go below zero", "price");
  if (D(doc.paidTotal).gt(D(input.price).plus(0.005))) throw new AppError(`The seller was already paid ${D(doc.paidTotal).toFixed(2)} — more than the new price`, "price");
  // the buy document: one line, recomputed at the new price (no tax on a used buy line)
  const [ln] = await tx.select().from(s.documentLines).where(eq(s.documentLines.documentId, doc.id)).orderBy(s.documentLines.lineNo).limit(1);
  const ctx = await taxContextFor(tx, bid, doc.locationId, doc.contactId, localDay(doc.docDate, session.business!.timeZone));
  const c = await computeLine(tx, ctx, { variationId: ln!.variationId, quantity: 1, unitPrice: input.price, priceMode: "inclusive", taxCategoryId: ln!.taxCategoryId, description: ln!.description } as LineInput, ln!.lineNo);
  const totals = computeTotals([c], { discountType: null, discountValue: 0, shippingCharges: 0, otherCharges: [] });
  const { lineTax: _t, lineExc: _e, lineNo: _n, variationId: _v, ...cols } = c; void _t; void _e; void _n; void _v;
  await tx.update(s.documentLines).set(cols as Partial<typeof s.documentLines.$inferInsert>).where(eq(s.documentLines.id, ln!.id));
  await tx.update(s.documents).set({ ...totals, meta: { ...doc.meta, priceEdits: [...((doc.meta.priceEdits as unknown[]) ?? []), { at: new Date().toISOString(), by: session.user.id, from: d.buy_price, to: input.price }] }, updatedAt: new Date() }).where(eq(s.documents.id, doc.id));
  await refreshPaid(tx, doc.id);
  // stock: a qty-1 layer, so the unit cost moves by exactly the difference — through the ledger helper (layer, serial
  // cost and a cost_added serial event), the same trail as a refurbish cost
  await adjustLayerCost(tx, { businessId: bid, layerId: d.layer_id, amount: delta, documentId: doc.id, userId: session.user.id, note: `Price paid ${D(d.buy_price).toFixed(2)} → ${D(input.price).toFixed(2)}` });
  await tx.update(s.usedDeviceDetails).set({ buyPrice: s4(D(input.price)), updatedAt: new Date() }).where(eq(s.usedDeviceDetails.serialId, d.serial_id));
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "used_device", entityId: d.serial_id, action: "buy_price_changed", changes: { from: d.buy_price, to: input.price } });
  return { serialId: d.serial_id };
}

/** After the Repair module opened an internal job for the phone: hidden from the POS until it is back. */
export async function markInRepairTx(tx: Tx, session: Session, serialId: number) {
  const d = await lockDevice(tx, session, serialId);
  await tx.update(s.usedDeviceDetails).set({ listed: false, updatedAt: new Date() }).where(eq(s.usedDeviceDetails.serialId, d.serial_id));
  return d;
}

export const TABS = ["in_stock", "not_listed", "in_repair", "sold", "returned"] as const;
export type Tab = (typeof TABS)[number];
const tabWhere = (t: Tab) => ({
  in_stock: sql`ps.status = 'in_stock' and u.listed`,
  not_listed: sql`ps.status = 'in_stock' and not u.listed`,
  in_repair: sql`ps.status = 'in_repair'`,
  sold: sql`ps.status = 'sold'`,
  returned: sql`ps.status in ('returned', 'void', 'scrapped', 'lost', 'damaged')`,
}[t]);

export type DeviceListRow = {
  serialId: number; docNo: string | null; boughtAt: string; brand: string | null; model: string | null; storage: string | null; colour: string | null;
  imei: string; grade: string | null; days: number; cost: string | null; askingPrice: string | null; status: string; listed: boolean; location: string | null;
};
export const PAGE_SIZE = 50;

/** The used phones list: one tab, searched by IMEI, model, UD no. or seller mobile. Cost only with `view_buy_price`. */
export async function listDevices(db: Tx, session: Session, f: { tab: Tab; q?: string }, page = 1) {
  const bid = session.business!.id;
  const q = (f.q ?? "").trim();
  const like = `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  const n = normaliseSerial(q);
  const search = q ? sql`and (ps.serial_number like ${`%${n}%`} or ps.serial_2 like ${`%${n}%`} or u.model ilike ${like} or p.name ilike ${like} or c.mobile ilike ${like} or d.doc_no ilike ${like})` : sql``;
  const locs = can(session, "location.access_all") ? sql`` : sql`and (ps.location_id is null or ps.location_id in ${session.locationIds.length ? session.locationIds : [0]})`;
  const base = sql`from used_device_details u join product_serials ps on ps.id = u.serial_id join documents d on d.id = u.purchase_document_id
    join products p on p.id = ps.product_id left join brands b on b.id = p.brand_id left join contacts c on c.id = u.seller_contact_id left join locations l on l.id = ps.location_id
    where u.business_id = ${bid} and ${tabWhere(f.tab)} ${locs} ${search}`;
  const [rows, [cnt]] = await Promise.all([
    db.execute<DeviceListRow>(sql`select u.serial_id::int as "serialId", d.doc_no as "docNo", d.doc_date::text as "boughtAt", b.name as brand, u.model, u.storage, u.colour,
        ps.serial_number as imei, u.grade, greatest(0, extract(day from (coalesce(ps.sold_at, now()) - coalesce(ps.received_at, d.doc_date))))::int as days,
        ps.unit_cost::text as cost, u.asking_price::text as "askingPrice", ps.status, u.listed, l.name as location
      ${base} order by d.doc_date desc, u.serial_id desc limit ${PAGE_SIZE} offset ${(page - 1) * PAGE_SIZE}`),
    db.execute<{ n: number }>(sql`select count(*)::int as n ${base}`),
  ]);
  const showCost = can(session, "used_devices.view_buy_price");
  return { rows: rows.map((r) => ({ ...r, cost: showCost ? r.cost : null })), total: Number(cnt?.n ?? 0), page, pageSize: PAGE_SIZE };
}

export async function tabCounts(db: Tx, session: Session): Promise<Record<Tab, number>> {
  const locs = can(session, "location.access_all") ? sql`` : sql`and (ps.location_id is null or ps.location_id in ${session.locationIds.length ? session.locationIds : [0]})`;
  const [r] = await db.execute<Record<Tab, number>>(sql`select
      count(*) filter (where ${tabWhere("in_stock")})::int as in_stock, count(*) filter (where ${tabWhere("not_listed")})::int as not_listed,
      count(*) filter (where ${tabWhere("in_repair")})::int as in_repair, count(*) filter (where ${tabWhere("sold")})::int as sold,
      count(*) filter (where ${tabWhere("returned")})::int as returned
    from used_device_details u join product_serials ps on ps.id = u.serial_id where u.business_id = ${session.business!.id} ${locs}`);
  return { in_stock: r?.in_stock ?? 0, not_listed: r?.not_listed ?? 0, in_repair: r?.in_repair ?? 0, sold: r?.sold ?? 0, returned: r?.returned ?? 0 };
}

export type Device = {
  serialId: number; imei: string; imei2: string | null; status: string; marginScheme: boolean; listed: boolean;
  productId: number; productName: string; brand: string | null; model: string | null; storage: string | null; ram: string | null; colour: string | null;
  batteryHealth: number | null; included: string[]; condition: Record<string, boolean | null>; conditionScore: number | null; grade: string | null; remarks: string | null;
  askingPrice: string | null; minPrice: string | null; location: string | null; locationId: number | null; receivedAt: string | null; days: number;
  purchaseId: number; docNo: string | null; boughtAt: string; purchaseStatus: string; paidTotal: string; grandTotal: string;
  /** with used_devices.view_buy_price */
  money: { buyPrice: string; refurbishCost: string; cost: string | null; expectedProfit: string | null; soldPrice: string | null; profit: string | null;
    /** sold under the GST margin scheme: the margin and the tax charged on it */
    marginSale: { margin: string; taxable: string; tax: string } | null } | null;
  /** the debit note when it went back to the seller */
  sellerReturn: { docId: number; docNo: string | null; total: string; refunded: string; writtenOff: string | null } | null;
  /** with used_devices.view_seller */
  seller: { contactId: number; name: string; mobile: string; idProofType: string | null; idProofNumber: string | null; address: string | null; declarationAccepted: boolean } | null;
  sale: { docId: number; docNo: string | null; at: string | null; customer: string | null; price: string } | null;
  snapshot: Record<string, unknown>;
};

/** Device page: details, serial, the buy, the sale; the seller and money only with their keys. */
export async function getDevice(db: Tx, session: Session, serialId: number): Promise<Device | null> {
  const bid = session.business!.id;
  const [r] = await db.execute<Record<string, unknown>>(sql`
    select u.*, ps.serial_number, ps.serial_2, ps.status, ps.margin_scheme, ps.unit_cost::text as unit_cost, ps.location_id::int as location_id, ps.received_at::text as received_at,
           greatest(0, extract(day from (coalesce(ps.sold_at, now()) - coalesce(ps.received_at, d.doc_date))))::int as days,
           p.id::int as product_id, p.name as product_name, b.name as brand_name, l.name as location_name,
           d.id::int as purchase_id, d.doc_no, d.doc_date::text as doc_date, d.status as purchase_status, d.paid_total::text as paid_total, d.grand_total::text as grand_total, d.meta,
           c.display_name as seller_name, c.mobile as seller_mobile,
           sd.id::int as sale_doc_id, sd.doc_no as sale_doc_no, ps.sold_at::text as sold_at, sc.display_name as sale_customer, sl.unit_price_exc::text as sale_price_exc, sl.unit_price_inc::text as sale_price_inc,
           ml.margin::text as ml_margin, ml.taxable::text as ml_taxable, ml.tax::text as ml_tax,
           pr.id::int as ret_id, pr.doc_no as ret_no, pr.grand_total::text as ret_total, pr.meta->>'writtenOff' as ret_written_off,
           (select coalesce(sum(pa.amount), 0)::text from payment_allocations pa where pa.document_id = pr.id) as ret_refunded
      from used_device_details u join product_serials ps on ps.id = u.serial_id join documents d on d.id = u.purchase_document_id
      join products p on p.id = ps.product_id left join brands b on b.id = p.brand_id left join locations l on l.id = ps.location_id
      left join contacts c on c.id = u.seller_contact_id
      left join document_lines sl on sl.id = ps.sale_line_id and ps.status = 'sold' left join documents sd on sd.id = sl.document_id left join contacts sc on sc.id = sd.contact_id
      left join used_margin_lines ml on ml.document_line_id = sl.id
      left join lateral (select r.id, r.doc_no, r.grand_total, r.meta from documents r where r.parent_id = d.id and r.type = 'purchase_return' and r.status = 'final' order by r.id desc limit 1) pr on ps.status = 'returned'
     where u.serial_id = ${serialId} and u.business_id = ${bid}`);
  if (!r) return null;
  const locationId = (r.location_id as number | null) ?? null;
  if (!inMyLocations(session, locationId)) return null;
  const meta = (r.meta ?? {}) as Record<string, unknown>;
  const snap = (meta.usedDevice ?? {}) as Record<string, unknown>;
  const cost = r.unit_cost as string | null;
  const soldExc = r.sale_price_exc as string | null;
  const money = can(session, "used_devices.view_buy_price") ? {
    buyPrice: String(r.buy_price), refurbishCost: String(r.refurbish_cost), cost,
    expectedProfit: r.asking_price != null && cost != null ? D(r.asking_price as string).minus(cost).toFixed(2) : null,
    soldPrice: (r.sale_price_inc as string | null) ?? null, profit: soldExc != null && cost != null ? D(soldExc).minus(cost).toFixed(2) : null,
    marginSale: r.ml_margin != null ? { margin: String(r.ml_margin), taxable: String(r.ml_taxable), tax: String(r.ml_tax) } : null,
  } : null;
  return {
    serialId: Number(r.serial_id), imei: String(r.serial_number), imei2: (r.serial_2 as string | null) ?? null, status: String(r.status), marginScheme: !!r.margin_scheme, listed: !!r.listed,
    productId: Number(r.product_id), productName: String(r.product_name), brand: (r.brand_name as string | null) ?? null,
    model: r.model as string | null, storage: r.storage as string | null, ram: r.ram as string | null, colour: r.colour as string | null,
    batteryHealth: (r.battery_health as number | null) ?? null, included: (r.included as string[]) ?? [], condition: (r.condition as Record<string, boolean | null>) ?? {},
    conditionScore: (r.condition_score as number | null) ?? null, grade: r.grade as string | null, remarks: r.remarks as string | null,
    askingPrice: (r.asking_price as string | null) ?? null, minPrice: (r.min_price as string | null) ?? null,
    location: (r.location_name as string | null) ?? null, locationId, receivedAt: (r.received_at as string | null) ?? null, days: Number(r.days ?? 0),
    purchaseId: Number(r.purchase_id), docNo: (r.doc_no as string | null) ?? null, boughtAt: String(r.doc_date), purchaseStatus: String(r.purchase_status), paidTotal: String(r.paid_total), grandTotal: String(r.grand_total),
    money,
    seller: can(session, "used_devices.view_seller") ? { contactId: Number(r.seller_contact_id), name: String(r.seller_name ?? ""), mobile: String(r.seller_mobile ?? ""), idProofType: (r.id_proof_type as string | null) ?? null, idProofNumber: (r.id_proof_number as string | null) ?? null, address: (snap.sellerAddress as string | null) ?? null, declarationAccepted: !!r.declaration_accepted } : null,
    sellerReturn: r.ret_id ? { docId: Number(r.ret_id), docNo: (r.ret_no as string | null) ?? null, total: String(r.ret_total), refunded: String(r.ret_refunded ?? "0"), writtenOff: (r.ret_written_off as string | null) ?? null } : null,
    sale: r.sale_doc_id ? { docId: Number(r.sale_doc_id), docNo: (r.sale_doc_no as string | null) ?? null, at: (r.sold_at as string | null) ?? null, customer: (r.sale_customer as string | null) ?? null, price: String(r.sale_price_inc ?? "0") } : null,
    // the buy's own record (seller, ID): for the buy slip — the cashier who bought the phone prints it
    snapshot: can(session, "used_devices.view_seller") || can(session, "used_devices.buy") ? snap : {},
  };
}

export type RegisterRow = {
  purchaseId: number; docNo: string | null; boughtAt: string; status: string; sellerName: string | null; sellerMobile: string | null; sellerAddress: string | null;
  idProofType: string | null; idProofNumber: string | null; imei: string | null; imei2: string | null; brand: string | null; model: string | null; price: string;
  soldAt: string | null; soldTo: string | null; saleDocNo: string | null;
};
/** Police / KYC buy register (§7): every used buy in the date range (local dates, inclusive), from the buy's own snapshot. */
export async function buyRegister(db: Tx, session: Session, from: string, to: string): Promise<RegisterRow[]> {
  const bid = session.business!.id; const tz = session.business!.timeZone || "Asia/Kolkata";
  const locs = can(session, "location.access_all") ? sql`` : sql`and d.location_id in ${session.locationIds.length ? session.locationIds : [0]}`;
  return db.execute<RegisterRow>(sql`
    select d.id::int as "purchaseId", d.doc_no as "docNo", d.doc_date::text as "boughtAt", d.status,
           coalesce(d.meta->'usedDevice'->>'sellerName', c.display_name) as "sellerName", coalesce(d.meta->'usedDevice'->>'sellerMobile', c.mobile) as "sellerMobile",
           d.meta->'usedDevice'->>'sellerAddress' as "sellerAddress", d.meta->'usedDevice'->>'idProofType' as "idProofType", d.meta->'usedDevice'->>'idProofNumber' as "idProofNumber",
           d.meta->'usedDevice'->>'imei' as imei, d.meta->'usedDevice'->>'imei2' as imei2, d.meta->'usedDevice'->>'brand' as brand,
           concat_ws(' ', d.meta->'usedDevice'->>'model', d.meta->'usedDevice'->>'storage') as model, d.grand_total::text as price,
           case when ps.status = 'sold' then ps.sold_at::text end as "soldAt", case when ps.status = 'sold' then sc.display_name end as "soldTo", case when ps.status = 'sold' then sd.doc_no end as "saleDocNo"
      from documents d
      left join contacts c on c.id = d.contact_id
      left join document_lines dl on dl.document_id = d.id and dl.line_no = 1
      left join product_serials ps on ps.purchase_line_id = dl.id
      left join document_lines sl on sl.id = ps.sale_line_id left join documents sd on sd.id = sl.document_id left join contacts sc on sc.id = sd.contact_id
     where d.business_id = ${bid} and d.type = 'purchase' and d.sub_type = 'used_buy' ${locs}
       and (d.doc_date at time zone ${tz})::date between ${from}::date and ${to}::date
     order by d.doc_date, d.id`) as unknown as Promise<RegisterRow[]>;
}

/** POS IMEI scan (serial-actions.ts findSerialForSale): a used phone's asking price, grade and whether it may be sold. */
export async function usedSaleInfo(db: Tx, businessId: number, serialId: number) {
  const [r] = await db.execute<{ asking_price: string | null; min_price: string | null; grade: string | null; listed: boolean; model: string | null; storage: string | null; margin_scheme: boolean }>(sql`
    select u.asking_price::text, u.min_price::text, u.grade, u.listed, u.model, u.storage, ps.margin_scheme
      from used_device_details u join product_serials ps on ps.id = u.serial_id where u.serial_id = ${serialId} and u.business_id = ${businessId}`);
  return r ?? null;
}

export type PriceHint = { sold: number; inStock: number; avgSell: string | null; minSell: string | null; maxSell: string | null; avgDays: number | null; lastSoldAt: string | null; avgBuy: string | null; avgProfit: string | null };
/**
 * Price suggestion on the buy screen: how phones of the same brand + model (+ storage when given) bought here sold —
 * count, average / lowest / highest selling price (inc. tax), days to sell, and how many are still in stock. Buy price
 * and profit only with `used_devices.view_buy_price`.
 */
export async function priceHint(db: Tx, session: Session, brand: string, model: string, storage: string | null): Promise<PriceHint | null> {
  const bid = session.business!.id;
  if (!brand.trim() || !model.trim()) return null;
  const st = storage?.trim() ? sql`and lower(coalesce(u.storage, '')) = lower(${storage.trim()})` : sql``;
  const [r] = await db.execute<{ sold: number; in_stock: number; avg_sell: string | null; min_sell: string | null; max_sell: string | null; avg_days: string | null; last_sold: string | null; avg_buy: string | null; avg_profit: string | null }>(sql`
    select count(*) filter (where ps.status = 'sold')::int as sold, count(*) filter (where ps.status = 'in_stock')::int as in_stock,
           avg(sl.unit_price_inc) filter (where ps.status = 'sold')::text as avg_sell, min(sl.unit_price_inc) filter (where ps.status = 'sold')::text as min_sell, max(sl.unit_price_inc) filter (where ps.status = 'sold')::text as max_sell,
           avg(extract(epoch from (ps.sold_at - ps.received_at)) / 86400) filter (where ps.status = 'sold')::text as avg_days, max(ps.sold_at)::text as last_sold,
           avg(u.buy_price)::text as avg_buy, avg(sl.unit_price_exc - ps.unit_cost) filter (where ps.status = 'sold')::text as avg_profit
      from used_device_details u join product_serials ps on ps.id = u.serial_id join products p on p.id = ps.product_id left join brands b on b.id = p.brand_id
      left join document_lines sl on sl.id = ps.sale_line_id and ps.status = 'sold'
     where u.business_id = ${bid} and ps.business_id = ${bid} and lower(b.name) = lower(${brand.trim()}) and lower(coalesce(u.model, '')) = lower(${model.trim()}) ${st}`);
  if (!r || (!r.sold && !r.in_stock)) return null;
  const m = (v: string | null) => (v == null ? null : D(v).toFixed(2));
  const money = can(session, "used_devices.view_buy_price");
  return { sold: r.sold, inStock: r.in_stock, avgSell: m(r.avg_sell), minSell: m(r.min_sell), maxSell: m(r.max_sell), avgDays: r.avg_days == null ? null : Math.round(Number(r.avg_days)), lastSoldAt: r.last_sold, avgBuy: money ? m(r.avg_buy) : null, avgProfit: money ? m(r.avg_profit) : null };
}

export type UsedInvoiceInfo = {
  /** per document line: sold under the margin scheme, and the used phone's IMEI / grade */
  lines: Record<number, { margin: boolean; imei: string | null; grade: string | null }>;
  hasMargin: boolean;
  /** the tax breakup of the lines NOT under the margin scheme (bill-discount share applied) — what the invoice may show */
  otherTax: Array<{ component: string; rate: number; amount: string }>;
};
/**
 * Invoice / receipt printing (modules/used-devices.md §Sell, §Tax): which lines sold a used phone and which were taxed
 * under the margin scheme. A margin-scheme invoice must not show that tax to the buyer, so the printed tax lines are
 * the other lines' only. null when the document has no used phone. A credit note finds its sale line's row.
 */
export async function usedInvoiceInfo(db: Tx, businessId: number, documentId: number): Promise<UsedInvoiceInfo | null> {
  const rows = await db.execute<{ id: number; quantity: string; unit_tax: string; tax_breakup: Array<{ component: string; rate: number; amount: string }> | null; margin: boolean; imei: string | null; grade: string | null; used: boolean; tax_amount: string }>(sql`
    select dl.id::int as id, dl.quantity::text as quantity, dl.unit_tax::text as unit_tax, dl.tax_breakup, d.tax_amount::text as tax_amount,
           exists (select 1 from used_margin_lines ml where ml.document_line_id in (dl.id, dl.source_line_id)) as margin,
           ps.serial_number as imei, u.grade, (u.serial_id is not null) as used
      from document_lines dl join documents d on d.id = dl.document_id
      left join lateral (select x.id, x.serial_number from product_serials x where x.business_id = ${businessId} and dl.serial_numbers is not null and x.serial_number = any(dl.serial_numbers) limit 1) ps on true
      left join used_device_details u on u.serial_id = ps.id and u.business_id = ${businessId}
     where dl.document_id = ${documentId} and d.business_id = ${businessId}
     order by dl.line_no`);
  if (!rows.some((r) => r.used || r.margin)) return null;
  const lineTax = rows.reduce((a, r) => a.plus(D(r.quantity).mul(D(r.unit_tax))), new Decimal(0));
  const keep = lineTax.gt(0.0001) ? Decimal.min(D(rows[0]!.tax_amount).div(lineTax), 1) : new Decimal(1);
  const comps = new Map<string, { component: string; rate: number; amount: Decimal }>();
  for (const r of rows) if (!r.margin) for (const c of r.tax_breakup ?? []) {
    const k = `${c.component}:${c.rate}`; const e = comps.get(k) ?? { component: c.component, rate: Number(c.rate), amount: new Decimal(0) };
    e.amount = e.amount.plus(D(c.amount)); comps.set(k, e);
  }
  return {
    lines: Object.fromEntries(rows.filter((r) => r.used || r.margin).map((r) => [Number(r.id), { margin: r.margin, imei: r.imei, grade: r.grade }])),
    hasMargin: rows.some((r) => r.margin),
    otherTax: [...comps.values()].filter((c) => c.amount.gt(0.00005)).map((c) => ({ component: c.component, rate: c.rate, amount: c.amount.mul(keep).toDecimalPlaces(2).toFixed(2) })),
  };
}

/** The wording printed on an invoice with margin-scheme lines (confirm with the business's CA). */
export const MARGIN_SCHEME_NOTE = "Second-hand goods sold under the margin scheme (Rule 32(5), CGST Rules): GST is charged on the margin only and is included in the price; it is not shown separately and no input tax credit is available.";
