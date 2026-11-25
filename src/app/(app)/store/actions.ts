"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action, AppError } from "@/lib/actions";
import { can, requirePermission } from "@/lib/auth/session";
import { isDesktop } from "@/lib/runtime";
import { dropStoreImages } from "@/lib/store/images";
import { CHECKOUT_MODES, MAX_PAGE_CHARS, SOCIAL_KEYS, STORE_FONTS, STORE_PAGES } from "@/lib/store/rules";
import {
  addProductListingsTx, changeProductImagesTx, createOnlineCategoryTx, deleteBannerTx, listProductListings, removeProductListingTx, saveBannerTx, saveProductListingTx,
  blockOrderNumberTx, saveOrderAddressTx, saveStoreSettingsTx, searchProductsToAdd, setNumberBlockedTx, setCategoryImage, setStoreBrandImageTx, setCategoryListingTx, setProductListingsVisibleTx, getProductListing, type ProductListingQuery,
} from "@/lib/services/store";
import { createStoreKey, revokeStoreKey, storeKeyErrors, updateStoreKey } from "@/lib/services/store-keys";
import { checkPaymentAccount, disconnectPaymentAccountTx, savePaymentAccountTx } from "@/lib/services/online-pay-settings";
import { refundForOrderTx, runRefund } from "@/lib/services/online-pay";
import Decimal from "decimal.js";

/**
 * docs/27 — the Online store screens' actions: Zod → permission (module `ecommerce`) → services/store.ts. The store
 * is set up on the website; PCs show it read-only (their copies sync down).
 */
const websiteOnly = () => { if (isDesktop()) throw new AppError("Set up the online store on the website."); };
const refresh = () => revalidatePath("/store", "layout");

const optStr = (max: number) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(max).nullable()).default(null);
const optDate = z.preprocess((v) => (v === "" || v == null ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date").nullable()).default(null);
const optAmount = z.preprocess((v) => (v === "" || v == null ? null : String(v)), z.string().regex(/^\d+(\.\d{1,4})?$/, "A number, like 120 or 99.50").nullable()).default(null);
const intLike = z.coerce.number().int();
const money = z.preprocess((v) => (v == null ? "" : String(v).trim()), z.string().regex(/^(\d+(\.\d{1,4})?)?$/, "A number, like 40 or 99.50"));
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Like 09:00");

// ── Settings ───────────────────────────────────────────────────────────────────────────────────────────────────────

export const saveStoreSettingsAction = action({
  schema: z.object({
    live: z.boolean(), locationId: z.coerce.number().int().positive().nullable(),
    name: z.string().trim().max(80), tagline: z.string().trim().max(160),
    primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, "A colour like #2563eb"),
    phone: z.string().trim().max(30), email: z.string().trim().max(120), whatsapp: z.string().trim().max(30), address: z.string().trim().max(300), notice: z.string().trim().max(200),
    hours: z.array(z.object({ day: z.number().int().min(0).max(6), closed: z.boolean(), open: time, close: time })).length(7),
    delivery: z.object({ enabled: z.boolean(), charge: money, freeAbove: money, minOrder: money }),
    pickup: z.object({ enabled: z.boolean() }),
    payments: z.object({ cod: z.boolean(), payAtPickup: z.boolean() }),
    showStock: z.enum(["status", "hide"]),
    // Look & pages (docs/27 §5b)
    secondaryColor: z.string().regex(/^(#[0-9a-fA-F]{6})?$/, "A colour like #e8743b"),
    corners: z.enum(["rounded", "square"]), font: z.enum(STORE_FONTS), cards: z.enum(["grid", "list"]),
    seoTitle: z.string().trim().max(70, "70 characters at most (Google cuts the rest)"), seoDescription: z.string().trim().max(170, "170 characters at most"),
    social: z.object(Object.fromEntries(SOCIAL_KEYS.map((k) => [k, z.string().trim().max(300)])) as Record<(typeof SOCIAL_KEYS)[number], z.ZodString>),
    pages: z.object(Object.fromEntries(STORE_PAGES.map((k) => [k, z.string().max(MAX_PAGE_CHARS, `${MAX_PAGE_CHARS} characters at most`)])) as Record<(typeof STORE_PAGES)[number], z.ZodString>),
    // Checkout (docs/27 §7b)
    checkout: z.enum(CHECKOUT_MODES), guestPin: z.boolean(),
    guestDailyLimit: z.coerce.number({ message: "A number of orders, like 50" }).int("A whole number").min(1, "At least 1").max(10_000, "10,000 at most"),
    // The customer's account (docs/27 §7c)
    accountBills: z.boolean(), accountStatement: z.boolean(), accountUpi: z.boolean(), accountAdvance: z.boolean(),
  }),
  // docs/27 §7f: the shop part needs ecommerce.settings, the Checkout / Customer account cards ecommerce.checkout; a
  // save keeps what is stored for the part the role may not change
  permission: "ecommerce.view",
  run: async (input, session) => {
    websiteOnly();
    const allow = { settings: can(session, "ecommerce.settings"), checkout: can(session, "ecommerce.checkout") };
    if (!allow.settings && !allow.checkout) throw new AppError("Your role can't change the store settings.");
    const db = await getDb();
    const r = await db.transaction((tx) => saveStoreSettingsTx(tx, session, input, allow));
    revalidatePath("/", "layout");
    return r;
  },
});

// ── Online orders (docs/27 §7b) ─────────────────────────────────────────────────────────────────────────────────────

const refreshOrder = (id: number) => { revalidatePath(`/sales/orders/${id}`); revalidatePath("/store/settings"); };

/** Block this number: no more orders or sign-ins from the number an online order came from. */
export const blockOrderNumberAction = action({
  schema: z.object({ orderId: intLike }), permission: "ecommerce.block_number",
  run: async ({ orderId }, session) => {
    websiteOnly();
    const r = await (await getDb()).transaction((tx) => blockOrderNumberTx(tx, session, orderId));
    refreshOrder(orderId);
    return r;
  },
});

/** Unblock a number (Store settings › Checkout). */
export const unblockNumberAction = action({
  schema: z.object({ phone: z.string().trim().min(1).max(30) }), permission: "ecommerce.checkout",
  run: async ({ phone }, session) => {
    websiteOnly();
    const r = await (await getDb()).transaction((tx) => setNumberBlockedTx(tx, session, phone, false));
    revalidatePath("/store/settings");
    return r;
  },
});

/** Save to customer: the address typed on an online order goes on the customer. */
export const saveOrderAddressAction = action({
  schema: z.object({ orderId: intLike }), permission: "contact.customer.update",
  run: async ({ orderId }, session) => {
    const r = await (await getDb()).transaction((tx) => saveOrderAddressTx(tx, session, orderId));
    refreshOrder(orderId);
    return r;
  },
});

/** The store's logo / app icon: a picture, or null to remove it. */
export const setStoreBrandImageAction = action({
  schema: z.object({ which: z.enum(["logo", "icon"]), file: z.instanceof(File).nullable().default(null) }),
  permission: "ecommerce.settings",
  run: async (input, session) => {
    websiteOnly();
    const r = await (await getDb()).transaction((tx) => setStoreBrandImageTx(tx, session, input.which, input.file));
    revalidatePath("/store/settings");
    return r;
  },
});

// ── Categories ─────────────────────────────────────────────────────────────────────────────────────────────────────

export const setCategoryListingAction = action({
  schema: z.object({ categoryId: intLike.positive(), isVisible: z.boolean(), sortOrder: z.coerce.number().int().min(-100000).max(100000).nullable().default(null) }),
  permission: "ecommerce.catalog",
  run: async (input, session) => {
    websiteOnly();
    const r = await (await getDb()).transaction((tx) => setCategoryListingTx(tx, session, input));
    refresh(); return r;
  },
});

export const createOnlineCategoryAction = action({
  schema: z.object({ name: z.string().trim().min(1, "Type the name").max(80), parentId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().positive().nullable()) }),
  permission: "ecommerce.catalog",
  run: async (input, session) => {
    websiteOnly();
    // a new category is a catalogue change as well
    await requirePermission("product.categories.manage");
    const r = await (await getDb()).transaction((tx) => createOnlineCategoryTx(tx, session, input));
    refresh(); revalidatePath("/products/categories"); return r;
  },
});

export const setCategoryImageAction = action({
  schema: z.object({ categoryId: intLike.positive(), file: z.instanceof(File).nullable().default(null) }),
  permission: "ecommerce.catalog",
  run: async (input, session) => {
    websiteOnly();
    const r = await (await getDb()).transaction((tx) => setCategoryImage(tx, session, input.categoryId, input.file));
    refresh(); return r;
  },
});

// ── Products ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The grid's next pages (InfiniteTable). */
export async function productListingsPage(q: ProductListingQuery, page: number) {
  const session = await requirePermission("ecommerce.view");
  const r = await listProductListings(session, { ...q, page });
  return { rows: r.rows, total: r.total };
}

export async function productListingDetail(id: number) {
  const session = await requirePermission("ecommerce.view");
  return getProductListing(session, Math.trunc(id));
}

export async function searchProductsToAddAction(q: { search?: string; categoryId?: number | null }) {
  const session = await requirePermission("ecommerce.catalog");
  return searchProductsToAdd(session, { search: String(q.search ?? "").slice(0, 80), categoryId: q.categoryId ? Math.trunc(Number(q.categoryId)) || null : null });
}

export const addProductListingsAction = action({
  schema: z.object({ productIds: z.array(intLike.positive()).max(500).default([]), categoryId: z.coerce.number().int().positive().nullable().default(null) }),
  permission: "ecommerce.catalog",
  run: async (input, session) => {
    websiteOnly();
    const r = await (await getDb()).transaction((tx) => addProductListingsTx(tx, session, input));
    refresh(); return r;
  },
});

export const saveProductListingAction = action({
  schema: z.object({
    id: intLike.positive(), isVisible: z.boolean(), title: optStr(120), description: optStr(4000), isFeatured: z.boolean(), alwaysAvailable: z.boolean(),
    maxQty: optAmount, sortOrder: z.coerce.number().int().min(-100000).max(100000).default(0),
    offerKind: z.preprocess((v) => (v === "" ? null : v), z.enum(["price", "percent"]).nullable()).default(null), offerValue: optAmount, offerFrom: optDate, offerTo: optDate,
  }),
  permission: "ecommerce.catalog",
  run: async (input, session) => {
    websiteOnly();
    const r = await (await getDb()).transaction((tx) => saveProductListingTx(tx, session, input));
    refresh(); return r;
  },
});

export const setProductListingsVisibleAction = action({
  schema: z.object({ ids: z.array(intLike.positive()).min(1).max(500), isVisible: z.boolean() }),
  permission: "ecommerce.catalog",
  run: async (input, session) => {
    websiteOnly();
    const r = await (await getDb()).transaction((tx) => setProductListingsVisibleTx(tx, session, input.ids, input.isVisible));
    refresh(); return r;
  },
});

export const removeProductListingAction = action({
  schema: z.object({ id: intLike.positive() }),
  permission: "ecommerce.catalog",
  run: async (input, session) => {
    websiteOnly();
    const l = await (await getDb()).transaction((tx) => removeProductListingTx(tx, session, input.id));
    await dropStoreImages(session.business!.id, l.imageKeys);
    refresh(); return { productId: l.productId };
  },
});

export const changeProductImagesAction = action({
  schema: z.object({ id: intLike.positive(), add: z.instanceof(File).nullable().default(null), remove: optStr(200), makeMain: optStr(200) }),
  permission: "ecommerce.catalog",
  run: async (input, session) => {
    websiteOnly();
    const r = await (await getDb()).transaction((tx) => changeProductImagesTx(tx, session, input));
    refresh(); return r;
  },
});

// ── Banners ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const saveBannerAction = action({
  schema: z.object({
    id: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().positive().nullable()),
    title: optStr(80), subtitle: optStr(160), linkType: z.enum(["none", "category", "product", "url"]), linkRef: optStr(500),
    startsOn: optDate, endsOn: optDate, sortOrder: z.coerce.number().int().min(-100000).max(100000).default(0), isActive: z.boolean(),
    file: z.instanceof(File).nullable().default(null),
  }),
  permission: "ecommerce.banners",
  run: async (input, session) => {
    websiteOnly();
    const r = await (await getDb()).transaction((tx) => saveBannerTx(tx, session, input));
    refresh(); return r;
  },
});

export const deleteBannerAction = action({
  schema: z.object({ id: intLike.positive() }),
  permission: "ecommerce.banners",
  run: async (input, session) => {
    websiteOnly();
    const b = await (await getDb()).transaction((tx) => deleteBannerTx(tx, session, input.id));
    await dropStoreImages(session.business!.id, [b.imageKey]);
    refresh(); return { id: b.id };
  },
});

// ── API keys ───────────────────────────────────────────────────────────────────────────────────────────────────────

const origins = z.array(z.string().max(300)).max(50).default([]);

export const createStoreKeyAction = action({
  schema: z.object({ name: z.string().trim().min(1, "Name it, e.g. Website").max(60), channel: z.enum(["website", "android", "ios", "other"]), mode: z.enum(["test", "live"]), allowedOrigins: origins }),
  permission: "ecommerce.keys",
  run: async (input, session) => { websiteOnly(); const r = await createStoreKey(session, input); refresh(); return r; },
});

export const updateStoreKeyAction = action({
  schema: z.object({ id: intLike.positive(), name: z.string().trim().min(1, "Name it").max(60), allowedOrigins: origins }),
  permission: "ecommerce.keys",
  run: async (input, session) => { websiteOnly(); const r = await updateStoreKey(session, input); refresh(); return r; },
});

export const revokeStoreKeyAction = action({
  schema: z.object({ id: intLike.positive() }),
  permission: "ecommerce.keys",
  run: async (input, session) => { websiteOnly(); const r = await revokeStoreKey(session, input.id); refresh(); return r; },
});

export async function storeKeyErrorsAction(id: number) {
  const session = await requirePermission("ecommerce.keys");
  try { return await storeKeyErrors(session, Math.trunc(id)); } catch (e) { if (e instanceof AppError) return null; throw e; }
}

// ── Online payments (docs/27 §7d) ──────────────────────────────────────────────────────────────────────────────────

const mode = z.enum(["test", "live"]);

export const savePaymentAccountAction = action({
  schema: z.object({
    mode, keyId: z.string().trim().min(1, "Paste the key ID").max(60),
    keySecret: optStr(200), webhookSecret: optStr(200),
    onCheckout: z.boolean(), onBills: z.boolean(), onlineOnly: z.boolean(), whenLess: z.enum(["refund", "keep"]),
  }),
  permission: "ecommerce.payments",
  run: async (input, session) => {
    websiteOnly();
    const r = await (await getDb()).transaction((tx) => savePaymentAccountTx(tx, session, input));
    // new keys: check them straight away, so the screen says whether they work
    const check = r.changedKeys ? await checkPaymentAccount(session, input.mode) : null;
    revalidatePath("/store/payments"); revalidatePath("/store");
    return { ...r, check };
  },
});

export const checkPaymentAccountAction = action({
  schema: z.object({ mode }), permission: "ecommerce.payments",
  run: async ({ mode }, session) => { websiteOnly(); const r = await checkPaymentAccount(session, mode); revalidatePath("/store/payments"); return r; },
});

export const disconnectPaymentAccountAction = action({
  schema: z.object({ mode }), permission: "ecommerce.payments",
  run: async ({ mode }, session) => {
    websiteOnly();
    const r = await (await getDb()).transaction((tx) => disconnectPaymentAccountTx(tx, session, mode));
    revalidatePath("/store/payments"); revalidatePath("/store");
    return r;
  },
});

/** Refund (part of) what was paid online for an order, through Razorpay. */
export const refundOnlineAction = action({
  schema: z.object({
    orderId: intLike.positive(),
    amount: z.preprocess((v) => (v == null ? "" : String(v).trim()), z.string().regex(/^\d+(\.\d{1,2})?$/, "An amount, like 642 or 99.50")),
    reason: z.string().trim().min(1, "Say why (the customer doesn't see it)").max(200),
  }),
  permission: "ecommerce.refund",
  run: async ({ orderId, amount, reason }, session) => {
    websiteOnly();
    const amt = new Decimal(amount);
    if (amt.lte(0)) throw new AppError("More than 0", "amount");
    const made = await (await getDb()).transaction((tx) => refundForOrderTx(tx, session, orderId, amt, reason));
    // ask Razorpay now; a blip is retried by the job
    const results = [];
    for (const m of made) { try { results.push((await runRefund(session.business!.id, m.onlineId, m.refundPaymentId)).result); } catch (e) { results.push({ retry: e instanceof Error ? e.message : String(e) }); } }
    refreshOrder(orderId);
    return { refunded: made.reduce((a, m) => a.plus(m.amount), new Decimal(0)).toFixed(2), results };
  },
});
