import "server-only";
import { sql, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import { businessCountry } from "@/lib/countries";
import { storeImageUrl } from "./images";
import { isOpenNow, localNow, offerPrice, STORE_PAGE_TITLES, STORE_PAGES, type Offer, type StorePage } from "./rules";
import { enumParam, intParam, StoreApiError, type StoreCtx } from "./api";
import { publicUpi } from "@/lib/services/public-docs";
import { storePayAccount } from "./pay";
import { freeStock, inStockSql, stockSource, storeLocationId } from "./availability";

/**
 * docs/27 §5 — the Store API's catalogue (E2): the store, its banners, categories and products. Read-only; every query
 * is scoped to the key's business and to what the Online store screens switched on. Money is a string with the
 * currency's decimals (never a float); stock is only ever "in stock or not", never a quantity.
 */

const money = (v: string | Decimal | null | undefined, dp: number) => (v == null ? null : new Decimal(v).toFixed(dp));
const httpsOnly = (u: string | null | undefined) => (u && /^https:\/\//i.test(u) ? u : null);

const storeLocation = (ctx: StoreCtx) => storeLocationId(ctx.businessId, ctx.settings.locationId);

// ── GET /store ─────────────────────────────────────────────────────────────────────────────────────────────────────

export async function getStore(ctx: StoreCtx) {
  const st = ctx.settings;
  const upi = st.accountUpi && st.accountBills ? await publicUpi(ctx.businessId) : null;
  // docs/27 §7d: the shop's own Razorpay for this key's mode
  const rzp = await storePayAccount(ctx);
  const online = !!rzp && rzp.onCheckout;
  const dp = ctx.business.currencyPrecision;
  const opt = (v: string) => (v ? money(v, dp) : null);
  return {
    name: st.name || ctx.business.name,
    tagline: st.tagline || null,
    // the store's own logo first (Store settings › Look & pages), then the business logo when it is a public https link
    logoUrl: storeImageUrl(st.logoKey, ctx.base) ?? httpsOnly(ctx.business.logoUrl),
    iconUrl: storeImageUrl(st.iconKey ?? st.logoKey, ctx.base),
    primaryColor: st.primaryColor,
    secondaryColor: st.secondaryColor || null,
    look: { corners: st.corners, font: st.font, cards: st.cards },
    seo: { title: st.seoTitle || null, description: st.seoDescription || null },
    social: { instagram: st.social.instagram || null, facebook: st.social.facebook || null, youtube: st.social.youtube || null, website: st.social.website || null },
    pages: STORE_PAGES.filter((k) => st.pages[k]).map((k) => ({ slug: k, title: STORE_PAGE_TITLES[k] })),
    notice: st.notice || null,
    contact: { phone: st.phone || null, email: st.email || null, whatsapp: st.whatsapp || null, address: st.address || null },
    currency: { code: ctx.business.currencyCode, symbol: ctx.business.currencySymbol, decimals: dp, placement: ctx.business.currencyPlacement === "after" ? "after" : "before" },
    timeZone: ctx.business.timeZone,
    // what a number typed without "+" is taken as (sign-in), so the shop front shows the right prefix
    country: (({ code, dialCode }) => ({ code, dialCode }))(businessCountry(ctx.business)),
    hours: st.hours,
    openNow: isOpenNow(st.hours, ctx.business.timeZone),
    orderTypes: {
      delivery: { enabled: st.delivery.enabled, charge: opt(st.delivery.charge) ?? money("0", dp), freeAbove: opt(st.delivery.freeAbove), minOrder: opt(st.delivery.minOrder) },
      pickup: { enabled: st.pickup.enabled },
    },
    payments: {
      cashOnDelivery: st.payments.cod && !(online && rzp!.onlineOnly), payAtPickup: st.payments.payAtPickup && !(online && rzp!.onlineOnly),
      online: online ? { provider: "razorpay", keyId: rzp!.keyId, only: rzp!.onlineOnly } : null,
    },
    // docs/27 §7b: signin = a WhatsApp code before ordering, guest = no sign-in at all, both = the customer chooses
    checkout: { mode: st.checkout, guestPin: st.guestPin },
    // docs/27 §7c: what a signed-in customer's account shows (never to guests or on the order link)
    account: { bills: st.accountBills, statement: st.accountStatement, payByUpi: !!upi, payOnline: st.accountBills && !!rzp && rzp.onBills, showAdvance: st.accountAdvance },
    showStock: st.showStock === "status",
    live: st.live,
    mode: ctx.mode,
  };
}

// ── GET /pages/{slug} ──────────────────────────────────────────────────────────────────────────────────────────────

/** A footer page (About us, Delivery & returns, Privacy, Terms): its text with simple formatting, as typed. */
export async function getPage(ctx: StoreCtx, slug: string) {
  const k = slug as StorePage;
  if (!(STORE_PAGES as readonly string[]).includes(slug) || !ctx.settings.pages[k]) throw new StoreApiError(404, "NOT_FOUND", "There is no such page");
  return { slug: k, title: STORE_PAGE_TITLES[k], text: ctx.settings.pages[k], format: "simple" as const };
}

// ── GET /banners ───────────────────────────────────────────────────────────────────────────────────────────────────

export async function getBanners(ctx: StoreCtx) {
  const db = await getDb();
  const today = localNow(ctx.business.timeZone).date;
  const rows = await db.execute<{ id: number; image_key: string; title: string | null; subtitle: string | null; link_type: string; link_ref: string | null; ends_on: string | null }>(sql`
    select id, image_key, title, subtitle, link_type, link_ref, ends_on::text from ecom_banners
    where business_id = ${ctx.businessId} and is_active and deleted_at is null
      and (starts_on is null or starts_on <= ${today}::date) and (ends_on is null or ends_on >= ${today}::date)
    order by sort_order, id desc limit 20`);
  return {
    items: rows.map((b) => ({
      id: Number(b.id), imageUrl: storeImageUrl(b.image_key, ctx.base), title: b.title, subtitle: b.subtitle, endsOn: b.ends_on,
      link: b.link_type === "none" || !b.link_ref ? null
        : b.link_type === "url" ? { type: "url" as const, url: b.link_ref }
        : { type: b.link_type as "category" | "product", id: Number(b.link_ref) },
    })),
  };
}

// ── Products: what is visible, and its stock ───────────────────────────────────────────────────────────────────────

/** A listing the store shows: switched on, the product active, sellable and with at least one variation to sell. */
export const visible = (bid: number) => sql`l.business_id = ${bid} and l.is_visible and p.deleted_at is null and p.is_active and not p.not_for_selling and not p.is_rentable
  and exists (select 1 from variations v where v.product_id = p.id and v.deleted_at is null and v.is_active)`;

type ListRow = {
  id: number; listing_id: number; name: string; title: string | null; description: string | null; image_keys: string[]; image_url: string | null;
  category_id: number | null; category_name: string | null; offer_kind: Offer["offerKind"]; offer_value: string | null; offer_from: string | null; offer_to: string | null;
  is_featured: boolean; max_qty: string | null; always_available: boolean; in_stock: boolean; prices: string[]; unit: string | null; sold_by_weight: boolean; variations: number;
};

function productItem(ctx: StoreCtx, r: ListRow, today: string) {
  const dp = ctx.business.currencyPrecision;
  const offer: Offer = { offerKind: r.offer_kind, offerValue: r.offer_value, offerFrom: r.offer_from, offerTo: r.offer_to };
  const prices = (r.prices ?? []).map((p) => new Decimal(p));
  const low = prices.length ? Decimal.min(...prices) : new Decimal(0);
  const high = prices.length ? Decimal.max(...prices) : low;
  const offers = prices.map((p) => offerPrice(p.toString(), offer, today, dp)).filter((x): x is string => x !== null);
  const images = (r.image_keys ?? []).map((k) => storeImageUrl(k, ctx.base)!);
  const legacy = httpsOnly(r.image_url);
  return {
    id: Number(r.id),
    title: r.title || r.name,
    category: r.category_id ? { id: Number(r.category_id), name: r.category_name } : null,
    imageUrl: images[0] ?? legacy,
    images: images.length ? images : legacy ? [legacy] : [],
    price: money(low, dp)!,
    maxPrice: high.gt(low) ? money(high, dp) : null,
    offerPrice: offers.length ? Decimal.min(...offers.map((o) => new Decimal(o))).toFixed(dp) : null,
    offerEndsOn: offers.length ? r.offer_to : null,
    unit: r.unit,
    soldByWeight: !!r.sold_by_weight,
    inStock: ctx.settings.showStock === "status" ? !!r.in_stock : null,
    featured: !!r.is_featured,
    maxQty: r.max_qty ? new Decimal(r.max_qty).toString() : null,
    variationCount: Number(r.variations),
  };
}

const listSelect = (loc: number | null) => sql`
  select p.id, l.id as listing_id, p.name, l.title, coalesce(l.description, p.description) as description, l.image_keys, p.image_url,
         p.category_id, c.name as category_name, l.offer_kind, l.offer_value::text, l.offer_from::text, l.offer_to::text,
         l.is_featured, l.max_qty::text, l.always_available, ${inStockSql(loc)} as in_stock, u.short_name as unit, p.sold_by_weight,
         (select array_agg(v.sell_price_inc::text) from variations v where v.product_id = p.id and v.deleted_at is null and v.is_active) as prices,
         (select count(*)::int from variations v where v.product_id = p.id and v.deleted_at is null and v.is_active) as variations
  from ecom_product_listings l join products p on p.id = l.product_id
  left join categories c on c.id = p.category_id left join units u on u.id = p.unit_id`;

const SORTS = ["default", "name", "price_asc", "price_desc", "newest"] as const;
const minPrice = sql`(select min(v.sell_price_inc) from variations v where v.product_id = p.id and v.deleted_at is null and v.is_active)`;

// ── GET /products ──────────────────────────────────────────────────────────────────────────────────────────────────

export async function getProducts(ctx: StoreCtx) {
  const db = await getDb();
  const q = ctx.url.searchParams;
  const page = intParam(ctx.url, "page", { min: 1, max: 10_000, def: 1 })!;
  const pageSize = intParam(ctx.url, "pageSize", { min: 1, max: 50, def: 24 })!;
  const category = intParam(ctx.url, "category", { min: 1 });
  const sort = enumParam(ctx.url, "sort", SORTS, "default");
  const featured = q.get("featured");
  const inStockOnly = q.get("inStock");
  const term = (q.get("q") ?? "").trim().slice(0, 80);
  const loc = await storeLocation(ctx);
  const where: SQL[] = [visible(ctx.businessId)];
  if (category) where.push(sql`(p.category_id = ${category} or p.sub_category_id = ${category})`);
  if (featured === "1" || featured === "true") where.push(sql`l.is_featured`);
  if (inStockOnly === "1" || inStockOnly === "true") where.push(inStockSql(loc));
  if (term) where.push(sql`(p.name ilike ${`%${term}%`} or l.title ilike ${`%${term}%`})`);
  const w = sql.join(where, sql` and `);
  const order = sort === "name" ? sql`coalesce(l.title, p.name), p.id`
    : sort === "price_asc" ? sql`${minPrice} asc nulls last, p.id`
    : sort === "price_desc" ? sql`${minPrice} desc nulls last, p.id`
    : sort === "newest" ? sql`l.id desc`
    : sql`l.is_featured desc, l.sort_order, coalesce(l.title, p.name), p.id`;
  const rows = await db.execute<ListRow>(sql`${listSelect(loc)} where ${w} order by ${order} limit ${pageSize} offset ${(page - 1) * pageSize}`);
  const [{ n } = { n: 0 }] = await db.execute<{ n: number }>(sql`select count(*)::int as n from ecom_product_listings l join products p on p.id = l.product_id where ${w}`);
  const today = localNow(ctx.business.timeZone).date;
  const total = Number(n);
  return { items: rows.map((r) => productItem(ctx, r, today)), page, pageSize, total, hasMore: page * pageSize < total };
}

// ── GET /products/{id} ─────────────────────────────────────────────────────────────────────────────────────────────

export async function getProduct(ctx: StoreCtx, rawId: string) {
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) throw new StoreApiError(404, "NOT_FOUND", "No such product in this store.");
  const db = await getDb();
  const loc = await storeLocation(ctx);
  const [r] = await db.execute<ListRow>(sql`${listSelect(loc)} where ${visible(ctx.businessId)} and p.id = ${id}`);
  if (!r) throw new StoreApiError(404, "NOT_FOUND", "No such product in this store.");
  const today = localNow(ctx.business.timeZone).date;
  const offer: Offer = { offerKind: r.offer_kind, offerValue: r.offer_value, offerFrom: r.offer_from, offerTo: r.offer_to };
  const dp = ctx.business.currencyPrecision;
  const vars = await db.execute<{ id: number; name: string; attribute_values: Record<string, string>; price: string; in_stock: boolean }>(sql`
    select v.id, v.name, v.attribute_values, v.sell_price_inc::text as price,
           (l.always_available or not p.manage_stock or ${freeStock(loc, stockSource, sql`p.stock_from_variation_id`)} > 0) as in_stock
    from variations v join products p on p.id = v.product_id join ecom_product_listings l on l.product_id = p.id and l.business_id = ${ctx.businessId}
    where v.product_id = ${id} and v.deleted_at is null and v.is_active order by v.id`);
  const showStock = ctx.settings.showStock === "status";
  return {
    ...productItem(ctx, r, today),
    description: r.description,
    variations: vars.map((v) => ({
      id: Number(v.id), name: v.name === "DEFAULT" ? null : v.name, attributes: v.attribute_values ?? {},
      price: money(v.price, dp)!, offerPrice: offerPrice(v.price, offer, today, dp), inStock: showStock ? !!v.in_stock : null,
    })),
  };
}

// ── GET /categories ────────────────────────────────────────────────────────────────────────────────────────────────

type CatRow = { id: number; parent_id: number | null; name: string; image_key: string | null; sort: number; products: number };
type CatNode = { id: number; name: string; imageUrl: string | null; productCount: number; children: CatNode[] };

export async function getCategories(ctx: StoreCtx) {
  const db = await getDb();
  const bid = ctx.businessId;
  const rows = await db.execute<CatRow>(sql`
    select c.id, c.parent_id, c.name, l.image_key, l.sort_order as sort,
           (select count(*)::int from ecom_product_listings l2 join products p on p.id = l2.product_id
             where l2.business_id = ${bid} and l2.is_visible and p.deleted_at is null and p.is_active and not p.not_for_selling and not p.is_rentable
               and (p.category_id = c.id or p.sub_category_id = c.id)) as products
    from ecom_category_listings l join categories c on c.id = l.category_id
    where l.business_id = ${bid} and l.is_visible and c.deleted_at is null
    order by l.sort_order, c.name`);
  const nodes = new Map<number, CatNode & { parentId: number | null }>();
  for (const r of rows) nodes.set(Number(r.id), { id: Number(r.id), name: r.name, imageUrl: storeImageUrl(r.image_key, ctx.base), productCount: Number(r.products), children: [], parentId: r.parent_id == null ? null : Number(r.parent_id) });
  const top: CatNode[] = [];
  // a sub-category whose parent isn't shown online stands at the top level
  for (const n of nodes.values()) { const parent = n.parentId ? nodes.get(n.parentId) : undefined; (parent ? parent.children : top).push(n); }
  const strip = (n: CatNode & { parentId?: number | null }): CatNode => ({ id: n.id, name: n.name, imageUrl: n.imageUrl, productCount: n.productCount, children: n.children.map(strip) });
  return { items: top.map(strip) };
}
