"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action, AppError } from "@/lib/actions";
import { requirePermission } from "@/lib/auth/session";
import { isDesktop } from "@/lib/runtime";
import { dropStoreImages } from "@/lib/store/images";
import { MAX_PAGE_CHARS, SOCIAL_KEYS, STORE_FONTS, STORE_PAGES } from "@/lib/store/rules";
import {
  addProductListingsTx, changeProductImagesTx, createOnlineCategoryTx, deleteBannerTx, listProductListings, removeProductListingTx, saveBannerTx, saveProductListingTx,
  saveStoreSettingsTx, searchProductsToAdd, setCategoryImage, setStoreBrandImageTx, setCategoryListingTx, setProductListingsVisibleTx, getProductListing, type ProductListingQuery,
} from "@/lib/services/store";
import { createStoreKey, revokeStoreKey, storeKeyErrors, updateStoreKey } from "@/lib/services/store-keys";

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
  }),
  permission: "ecommerce.manage",
  run: async (input, session) => {
    websiteOnly();
    const db = await getDb();
    const r = await db.transaction((tx) => saveStoreSettingsTx(tx, session, input));
    revalidatePath("/", "layout");
    return r;
  },
});

/** The store's logo / app icon: a picture, or null to remove it. */
export const setStoreBrandImageAction = action({
  schema: z.object({ which: z.enum(["logo", "icon"]), file: z.instanceof(File).nullable().default(null) }),
  permission: "ecommerce.manage",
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
  permission: "ecommerce.manage",
  run: async (input, session) => {
    websiteOnly();
    const r = await (await getDb()).transaction((tx) => setCategoryListingTx(tx, session, input));
    refresh(); return r;
  },
});

export const createOnlineCategoryAction = action({
  schema: z.object({ name: z.string().trim().min(1, "Type the name").max(80), parentId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().positive().nullable()) }),
  permission: "ecommerce.manage",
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
  permission: "ecommerce.manage",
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
  const session = await requirePermission("ecommerce.manage");
  return searchProductsToAdd(session, { search: String(q.search ?? "").slice(0, 80), categoryId: q.categoryId ? Math.trunc(Number(q.categoryId)) || null : null });
}

export const addProductListingsAction = action({
  schema: z.object({ productIds: z.array(intLike.positive()).max(500).default([]), categoryId: z.coerce.number().int().positive().nullable().default(null) }),
  permission: "ecommerce.manage",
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
  permission: "ecommerce.manage",
  run: async (input, session) => {
    websiteOnly();
    const r = await (await getDb()).transaction((tx) => saveProductListingTx(tx, session, input));
    refresh(); return r;
  },
});

export const setProductListingsVisibleAction = action({
  schema: z.object({ ids: z.array(intLike.positive()).min(1).max(500), isVisible: z.boolean() }),
  permission: "ecommerce.manage",
  run: async (input, session) => {
    websiteOnly();
    const r = await (await getDb()).transaction((tx) => setProductListingsVisibleTx(tx, session, input.ids, input.isVisible));
    refresh(); return r;
  },
});

export const removeProductListingAction = action({
  schema: z.object({ id: intLike.positive() }),
  permission: "ecommerce.manage",
  run: async (input, session) => {
    websiteOnly();
    const l = await (await getDb()).transaction((tx) => removeProductListingTx(tx, session, input.id));
    await dropStoreImages(session.business!.id, l.imageKeys);
    refresh(); return { productId: l.productId };
  },
});

export const changeProductImagesAction = action({
  schema: z.object({ id: intLike.positive(), add: z.instanceof(File).nullable().default(null), remove: optStr(200), makeMain: optStr(200) }),
  permission: "ecommerce.manage",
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
  permission: "ecommerce.manage",
  run: async (input, session) => {
    websiteOnly();
    const r = await (await getDb()).transaction((tx) => saveBannerTx(tx, session, input));
    refresh(); return r;
  },
});

export const deleteBannerAction = action({
  schema: z.object({ id: intLike.positive() }),
  permission: "ecommerce.manage",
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
