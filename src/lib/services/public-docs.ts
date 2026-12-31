import "server-only";
import { branchUpi } from "./branch-accounts";
import { setDisplayCurrency } from "@/lib/format";
import { and, desc, eq, isNull, isNotNull, sql } from "drizzle-orm";
import { getDb, schema as s } from "@/lib/db/client";

/**
 * Data for the public (no-login) pages: the statement magic link `/s/[token]` and the shared invoice `/i/[publicId]`.
 * Nothing here takes a session — callers have already resolved an unguessable token (a ULID) to one record, and
 * everything returned belongs to that record's business.
 */

export type PublicShop = { name: string; mobile: string | null; email: string | null; website: string | null; address: string };

const SHOP = { name: s.locations.name, mobile: s.locations.mobile, email: s.locations.email, website: s.locations.website, line1: s.locations.addressLine1, line2: s.locations.addressLine2, city: s.locations.city, state: s.locations.state, zip: s.locations.zipCode };
type ShopRow = { name: string; mobile: string | null; email: string | null; website: string | null; line1: string | null; line2: string | null; city: string | null; state: string | null; zip: string | null };
const toShop = (r: ShopRow | undefined | null): PublicShop | null => r ? { name: r.name, mobile: r.mobile, email: r.email, website: r.website, address: [r.line1, r.line2, [r.city, r.state].filter(Boolean).join(", "), r.zip].filter(Boolean).join(", ") } : null;

/**
 * The branch a customer / supplier should call: the given location (an invoice's own), else where their latest bill
 * was made, else the main location — preferring one with a phone. The business itself has no phone of its own.
 */
export async function publicShop(businessId: number, opts: { locationId?: number | null; contactId?: number | null }): Promise<PublicShop | null> {
  const db = await getDb();
  if (opts.locationId) {
    const [r] = await db.select(SHOP).from(s.locations).where(and(eq(s.locations.id, opts.locationId), eq(s.locations.businessId, businessId), isNull(s.locations.deletedAt)));
    if (r?.mobile) return toShop(r);
  }
  if (opts.contactId) {
    const [r] = await db.select(SHOP).from(s.documents).innerJoin(s.locations, eq(s.locations.id, s.documents.locationId))
      .where(and(eq(s.documents.businessId, businessId), eq(s.documents.contactId, opts.contactId), isNull(s.locations.deletedAt), isNotNull(s.locations.mobile)))
      .orderBy(desc(s.documents.docDate)).limit(1);
    if (r) return toShop(r);
  }
  const [r] = await db.select(SHOP).from(s.locations).where(and(eq(s.locations.businessId, businessId), isNull(s.locations.deletedAt))).orderBy(sql`${s.locations.mobile} is null`, s.locations.id).limit(1);
  return toShop(r);
}

/**
 * A UPI id the business collects on. For a bill of a branch with its own payment accounts that branch's own, else the
 * first open account that has one — never one that belongs only to another such branch.
 */
export async function publicUpi(businessId: number, locationId?: number | null) {
  const own = await branchUpi(businessId, locationId);
  if (own) return own === "off" ? null : own;
  const db = await getDb();
  const [r] = await db.select({ upiId: s.paymentAccounts.upiId }).from(s.paymentAccounts)
    .where(and(eq(s.paymentAccounts.businessId, businessId), isNull(s.paymentAccounts.deletedAt), eq(s.paymentAccounts.isClosed, false), isNotNull(s.paymentAccounts.upiId),
      sql`not exists (select 1 from ${s.locations} l where l.id = ${s.paymentAccounts.locationId} and l.default_payment_accounts ->> 'own' = 'true')`)).orderBy(s.paymentAccounts.id).limit(1);
  return r?.upiId ?? null;
}

/** A final sale invoice by its public id, with what the customer needs to see (no cost, no internal notes). */
export async function saleByPublicId(publicId: string) {
  const db = await getDb();
  const d = await db.query.documents.findFirst({ where: and(eq(s.documents.publicId, publicId), eq(s.documents.type, "sale")) });
  if (!d || (d.status !== "final" && d.status !== "cancelled")) return null;
  const [b, customer, lines, pays] = await Promise.all([
    db.query.businesses.findFirst({ where: eq(s.businesses.id, d.businessId) }),
    d.contactId ? db.query.contacts.findFirst({ where: eq(s.contacts.id, d.contactId) }) : Promise.resolve(null),
    db.select({
      id: s.documentLines.id, quantity: s.documentLines.quantity, quantityReturned: s.documentLines.quantityReturned, unitPriceInc: s.documentLines.unitPriceInc, lineTotal: s.documentLines.lineTotal,
      name: sql<string>`coalesce(nullif(${s.documentLines.description}, ''), ${s.products.name})`,
      variation: sql<string | null>`case when coalesce(${s.documentLines.description}, '') = '' and ${s.variations.name} <> 'DEFAULT' then ${s.variations.name} end`,
      unit: s.units.shortName, hsn: s.products.hsnCode, note: s.documentLines.note, serialNumbers: s.documentLines.serialNumbers,
    }).from(s.documentLines).innerJoin(s.products, eq(s.products.id, s.documentLines.productId)).innerJoin(s.variations, eq(s.variations.id, s.documentLines.variationId)).leftJoin(s.units, eq(s.units.id, s.products.unitId))
      .where(eq(s.documentLines.documentId, d.id)).orderBy(s.documentLines.lineNo),
    db.select({ amount: s.paymentAllocations.amount, method: s.paymentMethods.name, paidAt: s.payments.paidAt }).from(s.paymentAllocations)
      .innerJoin(s.payments, and(eq(s.payments.id, s.paymentAllocations.paymentId), isNull(s.payments.deletedAt)))
      .leftJoin(s.paymentMethods, eq(s.paymentMethods.id, s.payments.paymentMethodId))
      .where(eq(s.paymentAllocations.documentId, d.id)).orderBy(s.payments.paidAt),
  ]);
  if (!b) return null;
  setDisplayCurrency(b); // amounts on the public page in this business's currency (lib/format.ts)
  return { doc: d, business: b, customer: customer && !customer.isDefault ? customer : null, lines, payments: pays };
}

/**
 * A used-phone buy (purchase, sub_type `used_buy`) by its public id: the seller's copy of the buy slip, sent from the
 * device page over WhatsApp. What the seller already knows — the phone, the price, what is paid and still due — and
 * no ID-proof number, address, cost or internal notes.
 */
export async function usedBuyByPublicId(publicId: string) {
  const db = await getDb();
  const d = await db.query.documents.findFirst({ where: and(eq(s.documents.publicId, publicId), eq(s.documents.type, "purchase"), eq(s.documents.subType, "used_buy")) });
  if (!d || d.status === "ordered") return null;
  const [b, seller, [phone]] = await Promise.all([
    db.query.businesses.findFirst({ where: eq(s.businesses.id, d.businessId) }),
    d.contactId ? db.query.contacts.findFirst({ where: eq(s.contacts.id, d.contactId) }) : Promise.resolve(null),
    db.execute<{ imei: string; imei2: string | null; brand: string | null; model: string | null; storage: string | null; colour: string | null; grade: string | null; battery: number | null }>(sql`
      select ps.serial_number as imei, ps.serial_2 as imei2, br.name as brand, u.model, u.storage, u.colour, u.grade, u.battery_health as battery
        from used_device_details u join product_serials ps on ps.id = u.serial_id join products p on p.id = ps.product_id left join brands br on br.id = p.brand_id
       where u.purchase_document_id = ${d.id} and u.business_id = ${d.businessId} limit 1`),
  ]);
  if (!b) return null;
  setDisplayCurrency(b);
  return { doc: d, business: b, sellerName: seller?.displayName ?? null, phone: phone ?? null };
}
