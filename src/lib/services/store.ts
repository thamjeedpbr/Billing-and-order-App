import "server-only";
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import type { Session } from "@/lib/auth/session";
import { amount, localNow, MAX_BLOCKED_PHONES, offerError, offerPrice, SOCIAL_KEYS, storeSettings, type StoreSettings } from "@/lib/store/rules";
import { dropStoreImages, isStoreImageOf, storeImageUrl, uploadStoreImage, type StoreImageKind } from "@/lib/store/images";
import { inStockSql, storeLocationId } from "@/lib/store/availability";
import { normalizePhone } from "@/lib/phone";
import { businessCountry } from "@/lib/countries";
import type { Tx } from "./stock";
import { publicUpi } from "./public-docs";
import { logEvent } from "@/lib/db/log";

/**
 * docs/27 — Online store (module `ecommerce`): the store's settings, which categories and products it shows (with an
 * online title, pictures and an offer), and the banners. Reads for the screens; `…Tx` writes run inside the action's
 * transaction. The Store API (lib/store/api.ts) reads the same rows.
 */

const bidOf = (session: Session) => session.business!.id;
const audit = (tx: Tx, session: Session, entity: string, entityId: number, action: string, changes: Record<string, unknown>) =>
  logEvent(tx, { businessId: bidOf(session), userId: session.user.id, entity, entityId, action, changes });

// ── Settings ───────────────────────────────────────────────────────────────────────────────────────────────────────

export async function storeSettingsView(session: Session) {
  const db = await getDb();
  const bid = bidOf(session);
  const [b] = await db.select({ settings: s.businesses.settings, name: s.businesses.name }).from(s.businesses).where(eq(s.businesses.id, bid));
  const locations = await db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations)
    .where(and(eq(s.locations.businessId, bid), eq(s.locations.isActive, true), eq(s.locations.switchedOff, false))).orderBy(asc(s.locations.id));
  // Pay by UPI on the customer's account needs a UPI ID on a payment account (docs/27 §7c)
  const upiId = await publicUpi(bid);
  return { settings: storeSettings(b?.settings as Record<string, unknown> | null), businessName: b?.name ?? "", locations, upiId };
}

/** The Checkout and Customer account cards (permission ecommerce.checkout); the rest is ecommerce.settings (docs/27 §7f). */
const CHECKOUT_FIELDS = ["checkout", "guestPin", "guestDailyLimit", "accountBills", "accountStatement", "accountUpi", "accountAdvance"] as const;

export async function saveStoreSettingsTx(tx: Tx, session: Session, input: Omit<StoreSettings, "logoKey" | "iconKey" | "otpDailyLimit" | "blockedPhones">,
  allow: { settings: boolean; checkout: boolean } = { settings: true, checkout: true }) {
  const bid = bidOf(session);
  // the pictures are uploaded on their own, the daily code limit is a platform knob and numbers are blocked from an
  // order (blockOnlineNumberTx): a save keeps what is stored
  const [b] = await tx.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bid)).for("update");
  const cur = storeSettings(b?.settings as Record<string, unknown> | null);
  const isCheckout = (k: string) => (CHECKOUT_FIELDS as readonly string[]).includes(k);
  // the part the role may not change stays as stored
  const merged: Record<string, unknown> = { ...input };
  for (const k of Object.keys(cur)) {
    if ((isCheckout(k) && !allow.checkout) || (!isCheckout(k) && !allow.settings)) merged[k] = cur[k as keyof StoreSettings];
  }
  const value = storeSettings({ ecommerce: { ...merged, logoKey: cur.logoKey, iconKey: cur.iconKey, otpDailyLimit: cur.otpDailyLimit, blockedPhones: cur.blockedPhones } });
  for (const k of SOCIAL_KEYS) {
    if (String(input.social?.[k] ?? "").trim() && !value.social[k]) throw new AppError("This link doesn't look right — use an https:// address, like instagram.com/yourshop", `social.${k}`);
  }
  if (value.locationId) {
    const [l] = await tx.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.id, value.locationId), eq(s.locations.businessId, bid), eq(s.locations.isActive, true)));
    if (!l) throw new AppError("Pick one of your shops", "locationId");
  }
  if (value.live && !value.delivery.enabled && !value.pickup.enabled) throw new AppError("Switch on delivery or pickup — or both", "delivery");
  if (value.live && !value.payments.cod && !value.payments.payAtPickup) {
    // online payment (docs/27 §7d) is a way to pay too
    const [on] = await tx.select({ id: s.ecomPaymentAccounts.id }).from(s.ecomPaymentAccounts).where(and(eq(s.ecomPaymentAccounts.businessId, bid), eq(s.ecomPaymentAccounts.mode, "live"), eq(s.ecomPaymentAccounts.onCheckout, true)));
    if (!on) throw new AppError("Allow at least one way to pay", "payments");
  }
  if (value.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email)) throw new AppError("That email address doesn't look right", "email");
  // docs/06 §17: numbers are stored with their country code, read against the business's country
  const home = businessCountry(session.business);
  for (const [field, label] of [["phone", "Phone"], ["whatsapp", "WhatsApp"]] as const) {
    const ph = normalizePhone(value[field], home, { label });
    if (!ph.ok) throw new AppError(ph.message, field);
    value[field] = ph.value ?? "";
  }
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{ecommerce}', ${JSON.stringify(value)}::jsonb), updated_at = now() where id = ${bid}`);
  await audit(tx, session, "business", bid, "store_settings", { live: value.live, locationId: value.locationId });
  return value;
}

// ── Online orders (docs/27 §7b): staff actions on an order from the shop front ─────────────────────────────────────

/** An online order of this business, row-locked. */
async function onlineOrderTx(tx: Tx, session: Session, orderId: number) {
  const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, orderId), eq(s.documents.businessId, bidOf(session)), eq(s.documents.type, "sales_order"), eq(s.documents.source, "web"))).for("update");
  if (!d) throw new AppError("Online order not found");
  return d;
}

/**
 * Block this number / unblock it: the store stops taking orders and sign-ins from it ("We can't take this order
 * online — please call the shop"). The customer record itself is not touched.
 */
export async function setNumberBlockedTx(tx: Tx, session: Session, phone: string, blocked: boolean) {
  const bid = bidOf(session);
  const ph = normalizePhone(phone, businessCountry(session.business), { required: true });
  if (!ph.ok || !ph.value) throw new AppError(ph.ok ? "Enter a mobile number" : ph.message, "phone");
  const [b] = await tx.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bid)).for("update");
  const cur = storeSettings(b?.settings as Record<string, unknown> | null);
  const list = blocked ? [...new Set([...cur.blockedPhones, ph.value])] : cur.blockedPhones.filter((x) => x !== ph.value);
  if (list.length > MAX_BLOCKED_PHONES) throw new AppError(`${MAX_BLOCKED_PHONES} numbers can be blocked at most. Unblock some in Store settings › Checkout.`);
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{ecommerce}', ${JSON.stringify({ ...cur, blockedPhones: list })}::jsonb), updated_at = now() where id = ${bid}`);
  await audit(tx, session, "business", bid, blocked ? "store_block_number" : "store_unblock_number", { phone: ph.value });
  return { phone: ph.value, blocked };
}

/** Block the number an online order came from. */
export async function blockOrderNumberTx(tx: Tx, session: Session, orderId: number) {
  const d = await onlineOrderTx(tx, session, orderId);
  const phone = ((d.meta ?? {}) as { online?: { phone?: string } }).online?.phone ?? d.deliveryAddress?.phone ?? "";
  if (!phone) throw new AppError("This order has no number to block");
  return setNumberBlockedTx(tx, session, phone, true);
}

/** Save to customer: the address typed on an online order becomes one of the customer's own (the shop's) addresses. */
export async function saveOrderAddressTx(tx: Tx, session: Session, orderId: number) {
  const d = await onlineOrderTx(tx, session, orderId);
  const a = d.deliveryAddress;
  if (!d.contactId || !a?.line1) throw new AppError("This order has no address to save");
  const [c] = await tx.select({ id: s.contacts.id, isDefault: s.contacts.isDefault }).from(s.contacts).where(and(eq(s.contacts.id, d.contactId), eq(s.contacts.businessId, bidOf(session))));
  if (!c || c.isDefault) throw new AppError("This order isn't on a customer");
  const ca = s.contactAddresses;
  const lat = a.lat == null ? null : String(a.lat), lng = a.lng == null ? null : String(a.lng);
  const same = await tx.select({ id: ca.id }).from(ca).where(and(eq(ca.contactId, c.id), eq(ca.line1, a.line1), lat == null ? isNull(ca.latitude) : eq(ca.latitude, new Decimal(lat).toFixed(7)))).limit(1);
  if (same[0]) return { id: same[0].id, added: false };
  const [has] = await tx.select({ n: sql<number>`count(*)::int` }).from(ca).where(and(eq(ca.contactId, c.id), sql`${ca.source} <> 'online'`, eq(ca.isDefaultShipping, true)));
  const [row] = await tx.insert(ca).values({
    contactId: c.id, label: "Delivery", line1: a.line1, line2: a.line2 ?? null, landmark: a.landmark ?? null, city: a.city ?? null, zipCode: a.pincode ?? null,
    latitude: lat == null ? null : new Decimal(lat).toFixed(7), longitude: lng == null ? null : new Decimal(lng).toFixed(7),
    // the first one the shop saves for delivery becomes the default
    isDefaultShipping: (has?.n ?? 0) === 0, isDefaultBilling: false, source: "staff",
  }).returning({ id: ca.id });
  await tx.update(s.documents).set({ meta: sql`${s.documents.meta} || ${JSON.stringify({ addressSaved: row!.id })}::jsonb` }).where(eq(s.documents.id, d.id));
  await audit(tx, session, "contact", c.id, "address_from_online_order", { orderId: d.id, addressId: row!.id });
  return { id: row!.id, added: true };
}

/** The store's logo or app icon (Look & pages): a new picture, or null to remove it. */
export async function setStoreBrandImageTx(tx: Tx, session: Session, which: "logo" | "icon", file: File | null) {
  const bid = bidOf(session);
  const [b] = await tx.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bid)).for("update");
  const cur = storeSettings(b?.settings as Record<string, unknown> | null);
  const field = which === "logo" ? "logoKey" : "iconKey";
  const key = file ? await uploadStoreImage(bid, "brand", file) : null;
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{ecommerce}', ${JSON.stringify({ ...cur, [field]: key })}::jsonb), updated_at = now() where id = ${bid}`);
  await audit(tx, session, "business", bid, `store_${which}`, { set: !!key });
  await dropStoreImages(bid, [cur[field]]);
  return { url: storeImageUrl(key) };
}

/** The overview's numbers. */
export async function storeOverview(session: Session) {
  const db = await getDb();
  const bid = bidOf(session);
  const { settings, locations } = await storeSettingsView(session);
  const loc = await storeLocationId(bid, settings.locationId);
  const today = localNow(session.business!.timeZone).date;
  const [r] = await db.execute<{ categories: number; products: number; hidden: number; offers: number; banners: number; out: number; all_categories: number; ending: number }>(sql`
    select (select count(*)::int from ecom_category_listings where business_id = ${bid} and is_visible) as categories,
           (select count(*)::int from ecom_product_listings where business_id = ${bid} and is_visible) as products,
           (select count(*)::int from ecom_product_listings where business_id = ${bid} and not is_visible) as hidden,
           (select count(*)::int from ecom_product_listings where business_id = ${bid} and is_visible and offer_kind is not null
              and (offer_to is null or offer_to >= ${today}::date)) as offers,
           (select count(*)::int from ecom_product_listings where business_id = ${bid} and is_visible and offer_kind is not null
              and offer_to between ${today}::date and ${today}::date + 6) as ending,
           (select count(*)::int from ecom_banners where business_id = ${bid} and is_active and deleted_at is null
              and (starts_on is null or starts_on <= ${today}::date) and (ends_on is null or ends_on >= ${today}::date)) as banners,
           (select count(*)::int from categories where business_id = ${bid} and deleted_at is null) as all_categories,
           (select count(*)::int from ecom_product_listings l join products p on p.id = l.product_id
              where l.business_id = ${bid} and l.is_visible and p.deleted_at is null and not ${inStockSql(loc)}) as out`);
  const n = (v: unknown) => Number(v ?? 0);
  return {
    categories: n(r?.categories), allCategories: n(r?.all_categories), products: n(r?.products), hidden: n(r?.hidden), offers: n(r?.offers), ending: n(r?.ending),
    banners: n(r?.banners), outOfStock: n(r?.out), settings, location: locations.find((l) => l.id === loc) ?? null,
  };
}

// ── Categories ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type CategoryListingRow = {
  categoryId: number; name: string; parentId: number | null; parentName: string | null; depth: number;
  listingId: number | null; isVisible: boolean; imageUrl: string | null; sortOrder: number; products: number;
};

/** Every category of the business (parents first), with its listing when it has one and how many listed products it holds. */
export async function listCategoryListings(session: Session): Promise<CategoryListingRow[]> {
  const db = await getDb();
  const bid = bidOf(session);
  const rows = await db.execute<{ category_id: number; name: string; parent_id: number | null; parent_name: string | null; listing_id: number | null; is_visible: boolean | null; image_key: string | null; sort_order: number | null; cat_sort: number; products: number }>(sql`
    select c.id as category_id, c.name, c.parent_id, p.name as parent_name, l.id as listing_id, l.is_visible, l.image_key, l.sort_order, c.sort_order as cat_sort,
           (select count(*)::int from ecom_product_listings pl join products pr on pr.id = pl.product_id
             where pl.business_id = ${bid} and pl.is_visible and pr.deleted_at is null and (pr.category_id = c.id or pr.sub_category_id = c.id)) as products
    from categories c
    left join categories p on p.id = c.parent_id
    left join ecom_category_listings l on l.category_id = c.id and l.business_id = ${bid}
    left join ecom_category_listings pl on pl.category_id = c.parent_id and pl.business_id = ${bid}
    where c.business_id = ${bid} and c.deleted_at is null
    -- the online order: top levels by their listing's order (else the category's), each followed by its children
    order by case when c.parent_id is null then coalesce(l.sort_order, c.sort_order) else coalesce(pl.sort_order, p.sort_order) end,
             coalesce(p.name, c.name), c.parent_id nulls first, coalesce(l.sort_order, c.sort_order), c.name`);
  return rows.map((r) => ({
    categoryId: Number(r.category_id), name: r.name, parentId: r.parent_id == null ? null : Number(r.parent_id), parentName: r.parent_name, depth: r.parent_id == null ? 0 : 1,
    listingId: r.listing_id == null ? null : Number(r.listing_id), isVisible: !!r.listing_id && !!r.is_visible, imageUrl: storeImageUrl(r.image_key), sortOrder: r.sort_order ?? r.cat_sort ?? 0,
    products: Number(r.products),
  }));
}

async function assertCategory(tx: Tx, bid: number, categoryId: number) {
  const [c] = await tx.select({ id: s.categories.id }).from(s.categories).where(and(eq(s.categories.id, categoryId), eq(s.categories.businessId, bid), isNull(s.categories.deletedAt)));
  if (!c) throw new AppError("That category was not found");
}

/** Show / hide a category online and set its order; makes the listing the first time. */
export async function setCategoryListingTx(tx: Tx, session: Session, input: { categoryId: number; isVisible: boolean; sortOrder?: number | null }) {
  const bid = bidOf(session);
  await assertCategory(tx, bid, input.categoryId);
  const [row] = await tx.insert(s.ecomCategoryListings).values({ businessId: bid, categoryId: input.categoryId, isVisible: input.isVisible, sortOrder: input.sortOrder ?? 0 })
    .onConflictDoUpdate({ target: [s.ecomCategoryListings.businessId, s.ecomCategoryListings.categoryId],
      set: { isVisible: input.isVisible, ...(input.sortOrder != null ? { sortOrder: input.sortOrder } : {}), updatedAt: new Date() } })
    .returning({ id: s.ecomCategoryListings.id });
  await audit(tx, session, "ecom_category", input.categoryId, input.isVisible ? "shown_online" : "hidden_online", { sortOrder: input.sortOrder ?? null });
  return { id: row!.id };
}

/** "+ New category" on the store's Categories screen: a normal category, already shown online. */
export async function createOnlineCategoryTx(tx: Tx, session: Session, input: { name: string; parentId: number | null }) {
  const bid = bidOf(session);
  if (input.parentId) await assertCategory(tx, bid, input.parentId);
  const [dup] = await tx.select({ id: s.categories.id }).from(s.categories)
    .where(and(eq(s.categories.businessId, bid), isNull(s.categories.deletedAt), eq(s.categories.name, input.name), input.parentId ? eq(s.categories.parentId, input.parentId) : isNull(s.categories.parentId)));
  if (dup) throw new AppError("A category with this name is already there — switch it on in the list", "name");
  const [c] = await tx.insert(s.categories).values({ businessId: bid, name: input.name, parentId: input.parentId }).returning({ id: s.categories.id });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "categories", entityId: c!.id, action: "created", changes: { name: input.name, parentId: input.parentId, from: "online store" } });
  await setCategoryListingTx(tx, session, { categoryId: c!.id, isVisible: true });
  return { id: c!.id };
}

/** Upload (or replace) a category's online picture. */
export async function setCategoryImage(tx: Tx, session: Session, categoryId: number, file: File | null) {
  const bid = bidOf(session);
  await assertCategory(tx, bid, categoryId);
  const [cur] = await tx.select({ id: s.ecomCategoryListings.id, imageKey: s.ecomCategoryListings.imageKey }).from(s.ecomCategoryListings)
    .where(and(eq(s.ecomCategoryListings.businessId, bid), eq(s.ecomCategoryListings.categoryId, categoryId)));
  const key = file ? await uploadStoreImage(bid, "category", file) : null;
  if (cur) await tx.update(s.ecomCategoryListings).set({ imageKey: key, updatedAt: new Date() }).where(eq(s.ecomCategoryListings.id, cur.id));
  else await tx.insert(s.ecomCategoryListings).values({ businessId: bid, categoryId, isVisible: false, imageKey: key });
  await dropStoreImages(bid, [cur?.imageKey]);
  return { imageUrl: storeImageUrl(key) };
}

// ── Products ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type ProductListingRow = {
  id: number; productId: number; name: string; title: string | null; sku: string; categoryName: string | null;
  price: string | null; priceTo: string | null; offerPrice: string | null; offerKind: "price" | "percent" | null; offerValue: string | null; offerFrom: string | null; offerTo: string | null;
  isVisible: boolean; isFeatured: boolean; alwaysAvailable: boolean; imageUrl: string | null; variations: number; productActive: boolean;
  /** as the shop front sees it at the store's location */
  inStock: boolean; managesStock: boolean;
};

export type ProductListingQuery = { search?: string; category?: number | null; show?: "all" | "visible" | "hidden" | "offers" | "featured" | "out"; page?: number; pageSize?: number };

/** Variations a shop sells: active, not deleted. */
const sellable = sql`v.deleted_at is null and v.is_active`;

export async function listProductListings(session: Session, q: ProductListingQuery) {
  const db = await getDb();
  const bid = bidOf(session);
  const pageSize = Math.min(Math.max(q.pageSize ?? 50, 1), 100);
  const page = Math.max(q.page ?? 1, 1);
  const today = localNow(session.business!.timeZone).date;
  const { settings } = await storeSettingsView(session);
  const loc = await storeLocationId(bid, settings.locationId);
  const where: SQL[] = [sql`l.business_id = ${bid}`, sql`p.deleted_at is null`];
  const term = q.search?.trim();
  if (term) where.push(sql`(p.name ilike ${`%${term}%`} or l.title ilike ${`%${term}%`} or p.sku ilike ${`%${term}%`})`);
  if (q.category) where.push(sql`(p.category_id = ${q.category} or p.sub_category_id = ${q.category})`);
  if (q.show === "visible") where.push(sql`l.is_visible`);
  if (q.show === "hidden") where.push(sql`not l.is_visible`);
  if (q.show === "featured") where.push(sql`l.is_featured`);
  if (q.show === "out") where.push(sql`l.is_visible and not ${inStockSql(loc)}`);
  if (q.show === "offers") where.push(sql`l.offer_kind is not null and (l.offer_to is null or l.offer_to >= ${today}::date)`);
  const w = sql.join(where, sql` and `);
  const rows = await db.execute<Record<string, unknown>>(sql`
    select l.id, l.product_id, p.name, l.title, p.sku, c.name as category_name, l.is_visible, l.is_featured, l.always_available, l.image_keys, p.image_url,
           l.offer_kind, l.offer_value::text, l.offer_from::text, l.offer_to::text, p.is_active and not p.not_for_selling as product_active,
           ${inStockSql(loc)} as in_stock, p.manage_stock,
           (select min(v.sell_price_inc)::text from variations v where v.product_id = p.id and ${sellable}) as price,
           (select max(v.sell_price_inc)::text from variations v where v.product_id = p.id and ${sellable}) as price_to,
           (select count(*)::int from variations v where v.product_id = p.id and ${sellable}) as variations
    from ecom_product_listings l join products p on p.id = l.product_id left join categories c on c.id = p.category_id
    where ${w}
    order by l.sort_order, p.name limit ${pageSize} offset ${(page - 1) * pageSize}`);
  const [{ n } = { n: 0 }] = await db.execute<{ n: number }>(sql`select count(*)::int as n from ecom_product_listings l join products p on p.id = l.product_id where ${w}`);
  const decimals = session.business!.currencyPrecision ?? 2;
  return {
    rows: rows.map((r): ProductListingRow => {
      const offer = { offerKind: (r.offer_kind as "price" | "percent" | null) ?? null, offerValue: (r.offer_value as string | null) ?? null, offerFrom: (r.offer_from as string | null) ?? null, offerTo: (r.offer_to as string | null) ?? null };
      const keys = (r.image_keys as string[] | null) ?? [];
      return {
        id: Number(r.id), productId: Number(r.product_id), name: String(r.name), title: (r.title as string | null) ?? null, sku: String(r.sku), categoryName: (r.category_name as string | null) ?? null,
        price: (r.price as string | null) ?? null, priceTo: (r.price_to as string | null) ?? null,
        offerPrice: r.price ? offerPrice(String(r.price), offer, today, decimals) : null, ...offer,
        isVisible: !!r.is_visible, isFeatured: !!r.is_featured, alwaysAvailable: !!r.always_available, productActive: !!r.product_active,
        inStock: !!r.in_stock, managesStock: !!r.manage_stock,
        imageUrl: storeImageUrl(keys[0]) ?? (typeof r.image_url === "string" && /^https:\/\//.test(r.image_url) ? r.image_url : null), variations: Number(r.variations),
      };
    }),
    total: Number(n), page, pageSize,
  };
}

/** How many listings each tab of Online products holds. */
export async function productListingCounts(session: Session) {
  const db = await getDb();
  const bid = bidOf(session);
  const today = localNow(session.business!.timeZone).date;
  const { settings } = await storeSettingsView(session);
  const loc = await storeLocationId(bid, settings.locationId);
  const [r] = await db.execute<Record<string, number>>(sql`
    select count(*)::int as all, count(*) filter (where l.is_visible)::int as visible, count(*) filter (where not l.is_visible)::int as hidden,
           count(*) filter (where l.offer_kind is not null and (l.offer_to is null or l.offer_to >= ${today}::date))::int as offers,
           count(*) filter (where l.is_featured)::int as featured,
           count(*) filter (where l.is_visible and not ${inStockSql(loc)})::int as out
    from ecom_product_listings l join products p on p.id = l.product_id where l.business_id = ${bid} and p.deleted_at is null`);
  const n = (k: string) => Number(r?.[k] ?? 0);
  return { all: n("all"), visible: n("visible"), hidden: n("hidden"), offers: n("offers"), featured: n("featured"), out: n("out") };
}

/** One listing for the side panel. */
export async function getProductListing(session: Session, id: number) {
  const db = await getDb();
  const bid = bidOf(session);
  const [l] = await db.select().from(s.ecomProductListings).where(and(eq(s.ecomProductListings.id, id), eq(s.ecomProductListings.businessId, bid)));
  if (!l) return null;
  const [p] = await db.select({ name: s.products.name, description: s.products.description, sku: s.products.sku, isActive: s.products.isActive, notForSelling: s.products.notForSelling })
    .from(s.products).where(eq(s.products.id, l.productId));
  const vars = await db.select({ id: s.variations.id, name: s.variations.name, price: s.variations.sellPriceInc }).from(s.variations)
    .where(and(eq(s.variations.productId, l.productId), isNull(s.variations.deletedAt), eq(s.variations.isActive, true))).orderBy(asc(s.variations.id));
  const today = localNow(session.business!.timeZone).date;
  const decimals = session.business!.currencyPrecision ?? 2;
  return {
    listing: l, product: p ?? null,
    images: l.imageKeys.map((k) => ({ key: k, url: storeImageUrl(k)! })),
    variations: vars.map((v) => ({ ...v, offerPrice: offerPrice(v.price, l, today, decimals) })),
  };
}

/** Products not yet in the store, for the "Add products" picker. */
export async function searchProductsToAdd(session: Session, q: { search?: string; categoryId?: number | null }) {
  const db = await getDb();
  const bid = bidOf(session);
  const where: SQL[] = [eq(s.products.businessId, bid), isNull(s.products.deletedAt), eq(s.products.isActive, true), eq(s.products.notForSelling, false), eq(s.products.isRentable, false),
    sql`not exists (select 1 from ecom_product_listings l where l.product_id = ${s.products.id})`];
  const term = q.search?.trim();
  if (term) where.push(or(ilike(s.products.name, `%${term}%`), ilike(s.products.sku, `%${term}%`))!);
  if (q.categoryId) where.push(or(eq(s.products.categoryId, q.categoryId), eq(s.products.subCategoryId, q.categoryId))!);
  const rows = await db.select({ id: s.products.id, name: s.products.name, sku: s.products.sku, category: s.categories.name })
    .from(s.products).leftJoin(s.categories, eq(s.categories.id, s.products.categoryId)).where(and(...where)).orderBy(asc(s.products.name)).limit(51);
  return { rows: rows.slice(0, 50), more: rows.length > 50 };
}

/** Add products to the store (shown, in their own order after what is there). Already listed ones are skipped. */
export async function addProductListingsTx(tx: Tx, session: Session, input: { productIds: number[]; categoryId: number | null }) {
  const bid = bidOf(session);
  let ids = [...new Set(input.productIds)];
  if (input.categoryId) {
    const inCat = await tx.select({ id: s.products.id }).from(s.products).where(and(eq(s.products.businessId, bid), isNull(s.products.deletedAt), eq(s.products.isActive, true),
      eq(s.products.notForSelling, false), eq(s.products.isRentable, false), or(eq(s.products.categoryId, input.categoryId), eq(s.products.subCategoryId, input.categoryId))));
    ids = [...new Set([...ids, ...inCat.map((r) => r.id)])];
  }
  if (!ids.length) throw new AppError("Pick at least one product");
  if (ids.length > 2000) throw new AppError("That's more than 2,000 products at once — add them a category at a time");
  const ok = await tx.select({ id: s.products.id }).from(s.products).where(and(eq(s.products.businessId, bid), isNull(s.products.deletedAt), inArray(s.products.id, ids)));
  if (!ok.length) throw new AppError("Those products were not found");
  const [{ max } = { max: 0 }] = await tx.execute<{ max: number }>(sql`select coalesce(max(sort_order), 0)::int as max from ecom_product_listings where business_id = ${bid}`);
  const added = await tx.insert(s.ecomProductListings).values(ok.map((p, i) => ({ businessId: bid, productId: p.id, sortOrder: Number(max) + i + 1 })))
    .onConflictDoNothing().returning({ id: s.ecomProductListings.id, productId: s.ecomProductListings.productId });
  const cats = await categoriesOnWithProductsTx(tx, bid, added.map((r) => r.productId));
  await audit(tx, session, "ecom_product", 0, "added_online", { count: added.length, categoryId: input.categoryId, categoriesOn: cats.on });
  return { added: added.length, skipped: ok.length - added.length, categoriesOn: cats.on, categoriesHidden: cats.hidden };
}

/**
 * Products just added online bring their categories (and the parents of those) online too, so the shop's menu shows
 * them. Only categories never set up online: one already there stays as it is — hidden stays hidden (the shop chose
 * that, or set its picture first), and its name comes back so the screen can say so.
 */
async function categoriesOnWithProductsTx(tx: Tx, bid: number, productIds: number[]): Promise<{ on: string[]; hidden: string[] }> {
  if (!productIds.length) return { on: [], hidden: [] };
  const list = sql.join(productIds.map((id) => sql`${id}`), sql`, `);
  const rows = await tx.execute<{ id: number; name: string; listed: boolean; visible: boolean | null }>(sql`
    with own as (
      select p.category_id as id from products p where p.business_id = ${bid} and p.id in (${list}) and p.category_id is not null
      union select p.sub_category_id from products p where p.business_id = ${bid} and p.id in (${list}) and p.sub_category_id is not null
    ), wanted as (
      select c.id from categories c join own on own.id = c.id where c.business_id = ${bid} and c.deleted_at is null
      union select c.parent_id from categories c join own on own.id = c.id where c.business_id = ${bid} and c.parent_id is not null
    )
    select c.id, c.name, l.id is not null as listed, l.is_visible as visible
    from categories c join wanted w on w.id = c.id
    left join ecom_category_listings l on l.category_id = c.id and l.business_id = ${bid}
    where c.business_id = ${bid} and c.deleted_at is null
    order by c.name`);
  const fresh = rows.filter((r) => !r.listed);
  if (fresh.length) {
    const [{ max } = { max: 0 }] = await tx.execute<{ max: number }>(sql`select coalesce(max(sort_order), 0)::int as max from ecom_category_listings where business_id = ${bid}`);
    await tx.insert(s.ecomCategoryListings).values(fresh.map((c, i) => ({ businessId: bid, categoryId: Number(c.id), isVisible: true, sortOrder: Number(max) + i + 1 }))).onConflictDoNothing();
  }
  return { on: fresh.map((r) => r.name), hidden: rows.filter((r) => r.listed && !r.visible).map((r) => r.name) };
}

export type ProductListingInput = {
  id: number; isVisible: boolean; title: string | null; description: string | null; isFeatured: boolean; alwaysAvailable: boolean;
  maxQty: string | null; sortOrder: number; offerKind: "price" | "percent" | null; offerValue: string | null; offerFrom: string | null; offerTo: string | null;
};

export async function saveProductListingTx(tx: Tx, session: Session, input: ProductListingInput) {
  const bid = bidOf(session);
  const [l] = await tx.select({ id: s.ecomProductListings.id, productId: s.ecomProductListings.productId }).from(s.ecomProductListings)
    .where(and(eq(s.ecomProductListings.id, input.id), eq(s.ecomProductListings.businessId, bid))).for("update");
  if (!l) throw new AppError("That product isn't in the store any more");
  const [{ n } = { n: 0 }] = await tx.execute<{ n: number }>(sql`select count(*)::int as n from variations v where v.product_id = ${l.productId} and ${sellable}`);
  const offer = { offerKind: input.offerKind, offerValue: input.offerKind ? amount(input.offerValue) || null : null, offerFrom: input.offerKind ? input.offerFrom : null, offerTo: input.offerKind ? input.offerTo : null };
  const bad = offerError(offer, Number(n));
  if (bad) throw new AppError(bad.message, bad.field);
  const maxQty = amount(input.maxQty);
  if (maxQty && new Decimal(maxQty).lte(0)) throw new AppError("Leave it empty for no limit", "maxQty");
  await tx.update(s.ecomProductListings).set({
    isVisible: input.isVisible, title: input.title || null, description: input.description || null, isFeatured: input.isFeatured, alwaysAvailable: input.alwaysAvailable,
    maxQty: maxQty || null, sortOrder: input.sortOrder, ...offer, updatedAt: new Date(),
  }).where(eq(s.ecomProductListings.id, l.id));
  await audit(tx, session, "ecom_product", l.productId, "updated_online", { isVisible: input.isVisible, offerKind: offer.offerKind, offerValue: offer.offerValue, offerFrom: offer.offerFrom, offerTo: offer.offerTo });
  return { id: l.id };
}

/** Show / hide many listings at once. */
export async function setProductListingsVisibleTx(tx: Tx, session: Session, ids: number[], isVisible: boolean) {
  const bid = bidOf(session);
  const r = await tx.update(s.ecomProductListings).set({ isVisible, updatedAt: new Date() })
    .where(and(eq(s.ecomProductListings.businessId, bid), inArray(s.ecomProductListings.id, ids))).returning({ id: s.ecomProductListings.id });
  await audit(tx, session, "ecom_product", 0, isVisible ? "shown_online" : "hidden_online", { count: r.length });
  return { changed: r.length };
}

/** Take a product out of the store (the product itself is untouched); its online pictures go too. */
export async function removeProductListingTx(tx: Tx, session: Session, id: number) {
  const bid = bidOf(session);
  const [l] = await tx.delete(s.ecomProductListings).where(and(eq(s.ecomProductListings.id, id), eq(s.ecomProductListings.businessId, bid)))
    .returning({ productId: s.ecomProductListings.productId, imageKeys: s.ecomProductListings.imageKeys });
  if (!l) throw new AppError("That product isn't in the store any more");
  await audit(tx, session, "ecom_product", l.productId, "removed_online", {});
  return l;
}

export const MAX_PRODUCT_IMAGES = 8;

/** Add a picture to a listing (last), or remove one / make one the main picture. */
export async function changeProductImagesTx(tx: Tx, session: Session, input: { id: number; add?: File | null; remove?: string | null; makeMain?: string | null }) {
  const bid = bidOf(session);
  const [l] = await tx.select({ id: s.ecomProductListings.id, imageKeys: s.ecomProductListings.imageKeys }).from(s.ecomProductListings)
    .where(and(eq(s.ecomProductListings.id, input.id), eq(s.ecomProductListings.businessId, bid))).for("update");
  if (!l) throw new AppError("That product isn't in the store any more");
  let keys = [...l.imageKeys];
  const drop: string[] = [];
  if (input.remove) { if (!keys.includes(input.remove)) throw new AppError("That picture was already removed"); keys = keys.filter((k) => k !== input.remove); drop.push(input.remove); }
  if (input.makeMain && keys.includes(input.makeMain)) keys = [input.makeMain, ...keys.filter((k) => k !== input.makeMain)];
  if (input.add) {
    if (keys.length >= MAX_PRODUCT_IMAGES) throw new AppError(`At most ${MAX_PRODUCT_IMAGES} pictures`, "file");
    keys.push(await uploadStoreImage(bid, "product", input.add));
  }
  await tx.update(s.ecomProductListings).set({ imageKeys: keys, updatedAt: new Date() }).where(eq(s.ecomProductListings.id, l.id));
  await dropStoreImages(bid, drop);
  return { images: keys.map((k) => ({ key: k, url: storeImageUrl(k)! })) };
}

// ── Banners ────────────────────────────────────────────────────────────────────────────────────────────────────────

export async function listBanners(session: Session) {
  const db = await getDb();
  const bid = bidOf(session);
  const rows = await db.select().from(s.ecomBanners).where(and(eq(s.ecomBanners.businessId, bid), isNull(s.ecomBanners.deletedAt)))
    .orderBy(asc(s.ecomBanners.sortOrder), desc(s.ecomBanners.id));
  return rows.map((b) => ({ ...b, imageUrl: storeImageUrl(b.imageKey)! }));
}

export type BannerInput = {
  id: number | null; title: string | null; subtitle: string | null; linkType: "none" | "category" | "product" | "url"; linkRef: string | null;
  startsOn: string | null; endsOn: string | null; sortOrder: number; isActive: boolean; file: File | null;
};

async function checkLink(tx: Tx, bid: number, type: BannerInput["linkType"], ref: string | null): Promise<string | null> {
  if (type === "none") return null;
  const v = (ref ?? "").trim();
  if (!v) throw new AppError(type === "url" ? "Type the web address" : `Pick the ${type}`, "linkRef");
  if (type === "url") {
    try { const u = new URL(v); if (u.protocol !== "https:") throw new Error(); return u.toString(); } catch { throw new AppError("Use a full https:// address", "linkRef"); }
  }
  const id = Number(v);
  if (!Number.isInteger(id) || id <= 0) throw new AppError(`Pick the ${type}`, "linkRef");
  const t = type === "category" ? s.categories : s.products;
  const [hit] = await tx.select({ id: t.id }).from(t).where(and(eq(t.id, id), eq(t.businessId, bid), isNull(t.deletedAt)));
  if (!hit) throw new AppError(`That ${type} was not found`, "linkRef");
  return String(id);
}

export async function saveBannerTx(tx: Tx, session: Session, input: BannerInput) {
  const bid = bidOf(session);
  if (input.startsOn && input.endsOn && input.endsOn < input.startsOn) throw new AppError("The banner ends before it starts", "endsOn");
  const linkRef = await checkLink(tx, bid, input.linkType, input.linkRef);
  const base = { title: input.title || null, subtitle: input.subtitle || null, linkType: input.linkType, linkRef, startsOn: input.startsOn, endsOn: input.endsOn, sortOrder: input.sortOrder, isActive: input.isActive };
  if (!input.id) {
    if (!input.file) throw new AppError("Pick the banner picture", "file");
    const imageKey = await uploadStoreImage(bid, "banner", input.file);
    const [b] = await tx.insert(s.ecomBanners).values({ businessId: bid, imageKey, ...base }).returning({ id: s.ecomBanners.id });
    await audit(tx, session, "ecom_banner", b!.id, "created", { title: base.title });
    return { id: b!.id };
  }
  const [cur] = await tx.select({ id: s.ecomBanners.id, imageKey: s.ecomBanners.imageKey }).from(s.ecomBanners)
    .where(and(eq(s.ecomBanners.id, input.id), eq(s.ecomBanners.businessId, bid), isNull(s.ecomBanners.deletedAt))).for("update");
  if (!cur) throw new AppError("That banner was not found");
  const imageKey = input.file ? await uploadStoreImage(bid, "banner", input.file) : cur.imageKey;
  await tx.update(s.ecomBanners).set({ ...base, imageKey, updatedAt: new Date() }).where(eq(s.ecomBanners.id, cur.id));
  if (imageKey !== cur.imageKey) await dropStoreImages(bid, [cur.imageKey]);
  await audit(tx, session, "ecom_banner", cur.id, "updated", { title: base.title, isActive: base.isActive });
  return { id: cur.id };
}

export async function deleteBannerTx(tx: Tx, session: Session, id: number) {
  const bid = bidOf(session);
  const [b] = await tx.update(s.ecomBanners).set({ deletedAt: new Date() })
    .where(and(eq(s.ecomBanners.id, id), eq(s.ecomBanners.businessId, bid), isNull(s.ecomBanners.deletedAt))).returning({ id: s.ecomBanners.id, imageKey: s.ecomBanners.imageKey });
  if (!b) throw new AppError("That banner was not found");
  await audit(tx, session, "ecom_banner", b.id, "deleted", {});
  return b;
}

/** For the banner link picker and the category filter: names only. */
export async function storePickLists(session: Session) {
  const db = await getDb();
  const bid = bidOf(session);
  const categories = await db.select({ id: s.categories.id, name: s.categories.name, parentId: s.categories.parentId }).from(s.categories)
    .where(and(eq(s.categories.businessId, bid), isNull(s.categories.deletedAt))).orderBy(asc(s.categories.sortOrder), asc(s.categories.name));
  return { categories };
}

/**
 * Names of the store products the banners open (product id → the name the shop front shows); a product no longer
 * online is left out. Picking one is a server search (lookups.ts storeProducts), so this never lists the catalogue.
 */
export async function onlineProductNames(session: Session, ids: number[]) {
  const want = [...new Set(ids.filter((n) => Number.isInteger(n) && n > 0))];
  if (!want.length) return [];
  const db = await getDb();
  const rows = await db.execute<{ id: number; name: string }>(sql`
    select p.id, coalesce(l.title, p.name) as name from ecom_product_listings l join products p on p.id = l.product_id
    where l.business_id = ${bidOf(session)} and p.deleted_at is null and p.id = any(${`{${want.join(",")}}`}::bigint[])`);
  return rows.map((r) => ({ id: Number(r.id), name: r.name }));
}

/** A storage key passed back from a screen must be one of this business's store pictures. */
export const ownImage = (session: Session, key: string | null | undefined) => !key || isStoreImageOf(bidOf(session), key);
export type { StoreImageKind };
