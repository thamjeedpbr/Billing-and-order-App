import "server-only";
import { and, asc, desc, eq, inArray, isNull, notInArray, sql, type SQL } from "drizzle-orm";
import { ulid } from "ulid";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { linkBusiness, publicToken } from "@/lib/db/tenant";
import { logEvent } from "@/lib/db/log";
import { can, type Session } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { localNow } from "@/lib/store/rules";
import { dropStoreImages, storeImageUrl, uploadStoreImage } from "@/lib/store/images";
import { readDesign, type CleanDesign, type DesignResult } from "@/lib/qr-menu/design";
import {
  KEEP_DESIGNS, MAX_MENU_ITEMS, MAX_PICTURES, MAX_SLIDES, PICTURE_NAME, menuColors, qrMenuSettings, tableNames,
  type ArrangedCategory, type ArrangedItem, type ArrangedSlide, type MenuColors, type MenuSection, type QrMenuSettings,
} from "@/lib/qr-menu/rules";
import type { QrOrderSettings } from "@/lib/qr-menu/order";
import type { Tx } from "./stock";
import { paymentAccountOf } from "./online-pay";
import { agentOptions } from "./commissions";

/**
 * docs/41 — QR menu (module `qr_menu`): which products guests see and how the public page is arranged, its colours and
 * designs, and the tables with their codes. Reads for the screens; `…Tx` writes run inside the action's transaction.
 * The guest page reads the same rows through `arrangedMenu` (services/qr-menu-public.ts).
 */

const bidOf = (session: Session) => session.business!.id;
const audit = (tx: Tx, session: Session, entity: string, entityId: number, action: string, changes: Record<string, unknown>) =>
  logEvent(tx, { businessId: bidOf(session), userId: session.user.id, entity, entityId, action, changes });
const https = (u: string | null) => (u && /^https:\/\//.test(u) ? u : null);
/** Products a guest can be shown at all. */
const SELLABLE = sql`p.deleted_at is null and p.is_active and not p.not_for_selling and not p.is_rentable
  and exists (select 1 from variations v where v.product_id = p.id and v.deleted_at is null and v.is_active)`;

// ── Reading ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type ArrangedMenu = { shop: string; sym: string; today: string; settings: QrMenuSettings; categories: ArrangedCategory[]; items: ArrangedItem[]; slides: ArrangedSlide[]; design: { id: number; name: string; clean: CleanDesign } | null; /** the link's price group */ group: string | null };
/** A variation's price in a group (Products › Price groups); no price there = the selling price. */
const groupPrice = (groupId: number) => sql`coalesce((select case when vp.price_type = 'percentage' then round(v.sell_price_inc * (100 - vp.value) / 100, 2) else vp.value end
  from variation_prices vp where vp.variation_id = v.id and vp.price_group_id = ${groupId}), v.sell_price_inc)::text`;

/** The whole arranged menu of a business, hidden things included — `guestMenu()` (rules.ts) is what takes them out. */
export async function arrangedMenu(bid: number, only?: { productIds: number[] } | null, /** a link's price group: each choice brings its price there too */ group?: { id: number; name: string } | null): Promise<ArrangedMenu> {
  const db = await getDb();
  const [b] = await db.select({ name: s.businesses.name, settings: s.businesses.settings, sym: s.businesses.currencySymbol, tz: s.businesses.timeZone }).from(s.businesses).where(eq(s.businesses.id, bid));
  const today = localNow(b!.tz).date;
  const [live] = await db.select({ id: s.qrMenuDesigns.id, name: s.qrMenuDesigns.name, clean: s.qrMenuDesigns.clean }).from(s.qrMenuDesigns)
    .where(and(eq(s.qrMenuDesigns.businessId, bid), eq(s.qrMenuDesigns.isLive, true))).orderBy(desc(s.qrMenuDesigns.id)).limit(1);
  const settings = qrMenuSettings(b!.settings as Record<string, unknown> | null, live?.clean.blocks.map((x) => x.id));
  const pick = only ? sql`and p.id = any(${`{${only.productIds.join(",")}}`}::bigint[])` : sql``;
  const rows = await db.execute<{ product_id: number; name: string; description: string | null; image_url: string | null; category_id: number | null; title: string | null; mdesc: string | null; image_key: string | null; is_visible: boolean; is_popular: boolean; sold_out: boolean; hidden: number[]; sold: Array<{ id: number; on: string }>; choices: Array<{ id: number; name: string; price: string; group?: string }> }>(sql`
    select p.id as product_id, p.name, p.description, p.image_url, c.id as category_id, m.title, m.description as mdesc, m.image_key, m.is_visible, m.is_popular,
           coalesce(m.sold_out_on = ${today}::date, false) as sold_out, m.hidden_variation_ids as hidden, m.sold_out_variations as sold,
           (select json_agg(json_build_object('id', v.id, 'name', v.name, 'price', v.sell_price_inc::text${group ? sql`, 'group', ${groupPrice(group.id)}` : sql``}) order by v.id) from variations v
             where v.product_id = p.id and v.deleted_at is null and v.is_active) as choices
    from qr_menu_items m join products p on p.id = m.product_id and p.business_id = ${bid}
    left join categories c on c.id = p.category_id and c.deleted_at is null
    where m.business_id = ${bid} and ${SELLABLE} ${pick}
    order by m.sort_order, p.name limit ${MAX_MENU_ITEMS}`);
  const items = rows.map((r): ArrangedItem => {
    const hidden = new Set((r.hidden ?? []).map(Number)), sold = new Set((r.sold ?? []).filter((x) => x.on === today).map((x) => Number(x.id)));
    return {
      productId: Number(r.product_id), productName: r.name, productDescription: r.description ?? "", productImage: https(r.image_url), title: r.title ?? "", description: r.mdesc ?? "", image: storeImageUrl(r.image_key),
      categoryId: Number(r.category_id ?? 0), on: r.is_visible, popular: r.is_popular, soldOut: r.sold_out,
      // the plain item beside its variants ("Broiler", then "Alpha") goes by the product's own name
      choices: r.choices.map((c) => ({ id: Number(c.id), name: c.name === "DEFAULT" ? r.name : c.name, price: c.price, ...(c.group == null ? {} : { group: c.group }), on: !hidden.has(Number(c.id)), soldOut: sold.has(Number(c.id)) })),
    };
  });
  const cats = await db.execute<{ id: number; name: string; title: string | null; is_visible: boolean | null }>(sql`
    select c.id, c.name, m.title, m.is_visible from categories c left join qr_menu_categories m on m.category_id = c.id and m.business_id = ${bid}
    where c.business_id = ${bid} and c.deleted_at is null
      and (m.id is not null or exists (select 1 from qr_menu_items i join products p on p.id = i.product_id where i.business_id = ${bid} and p.category_id = c.id))
    order by m.sort_order nulls last, c.sort_order, c.name`);
  const categories = cats.map((c): ArrangedCategory => ({ id: Number(c.id), name: c.name, title: c.title ?? "", on: c.is_visible ?? true }));
  if (items.some((i) => i.categoryId === 0)) categories.push({ id: 0, name: "Other", title: "", on: true });
  const slides = (await db.select().from(s.qrMenuSlides).where(eq(s.qrMenuSlides.businessId, bid)).orderBy(asc(s.qrMenuSlides.sortOrder), asc(s.qrMenuSlides.id))).map(slideView);
  return { shop: b!.name, sym: b!.sym, today, settings, categories, items, slides, design: live ?? null, group: group?.name ?? null };
}

/** The price group a customer buys at (their own, else their customer group's; docs/06 §1) and its prices; null = the usual ones. */
export async function groupPricesOf(db: Pick<Tx, "execute">, bid: number, contactId: number): Promise<{ id: number; prices: Map<number, string> } | null> {
  const [g] = [...await db.execute<{ id: number }>(sql`
    select g.id from contacts c left join customer_groups cg on cg.id = c.customer_group_id and cg.deleted_at is null
    join price_groups g on g.id = coalesce(c.price_group_id, cg.price_group_id) and g.business_id = ${bid} and g.is_active and g.deleted_at is null
    where c.id = ${contactId} and c.business_id = ${bid}`)];
  if (!g) return null;
  const rows = await db.execute<{ id: number; price: string }>(sql`
    select * from (select v.id, (case when vp.price_type = 'percentage' then round(v.sell_price_inc * (1 - vp.value / 100), 2) else vp.value end)::text as price
      from variation_prices vp join variations v on v.id = vp.variation_id where vp.price_group_id = ${g.id} and v.business_id = ${bid}) x where x.price::numeric > 0`);
  return { id: Number(g.id), prices: new Map([...rows].map((r) => [Number(r.id), r.price])) };
}

const slideView = (x: typeof s.qrMenuSlides.$inferSelect): ArrangedSlide => ({
  id: x.id, kind: x.kind, image: storeImageUrl(x.imageKey), title: x.title ?? "", subtitle: x.subtitle ?? "",
  link: x.linkType === "none" || !x.linkRef ? null : { type: x.linkType, id: Number(x.linkRef) }, startsOn: x.startsOn, endsOn: x.endsOn, isActive: x.isActive,
});

/** Products not on the menu yet, for the "Add products" window. */
export async function searchForMenu(session: Session, q: { search?: string; categoryId?: number | null }) {
  const db = await getDb(), bid = bidOf(session), term = q.search?.trim();
  const rows = await db.execute<{ id: number; name: string; sku: string; category: string | null }>(sql`
    select p.id, p.name, p.sku, c.name as category from products p left join categories c on c.id = p.category_id
    where p.business_id = ${bid} and ${SELLABLE} and not exists (select 1 from qr_menu_items m where m.product_id = p.id and m.business_id = ${bid})
      ${term ? sql`and (p.name ilike ${`%${term}%`} or p.sku ilike ${`%${term}%`})` : sql``} ${q.categoryId ? sql`and p.category_id = ${q.categoryId}` : sql``}
    order by p.name limit 51`);
  return { rows: rows.slice(0, 50).map((r) => ({ id: Number(r.id), name: r.name, sku: r.sku, category: r.category })), more: rows.length > 50 };
}

export async function menuCategoryOptions(session: Session) {
  return (await getDb()).select({ id: s.categories.id, name: s.categories.name }).from(s.categories)
    .where(and(eq(s.categories.businessId, bidOf(session)), isNull(s.categories.deletedAt), isNull(s.categories.parentId))).orderBy(asc(s.categories.name));
}

// ── Settings row ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Change part of settings.qrMenu, row-locked so two people saving different screens don't undo each other. */
async function patchSettings(tx: Tx, bid: number, change: (cur: QrMenuSettings) => Partial<QrMenuSettings>) {
  const [b] = await tx.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bid)).for("update");
  const all = (b?.settings ?? {}) as Record<string, unknown>;
  const cur = qrMenuSettings(all, await liveBlocks(tx, bid));
  const next = { ...cur, ...change(cur) };
  // the address the installed app opens is made with the first save
  if (!next.shopToken) next.shopToken = publicToken(await linkBusiness(tx, bid), newId());
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{qrMenu}', ${JSON.stringify(next)}::jsonb), updated_at = now() where id = ${bid}`);
  return next;
}
async function liveBlocks(tx: Tx, bid: number) {
  const [d] = await tx.select({ clean: s.qrMenuDesigns.clean }).from(s.qrMenuDesigns).where(and(eq(s.qrMenuDesigns.businessId, bid), eq(s.qrMenuDesigns.isLive, true))).orderBy(desc(s.qrMenuDesigns.id)).limit(1);
  return d?.clean.blocks.map((b) => b.id) ?? [];
}
const newId = () => ulid().toLowerCase();

export async function saveMenuSettingsTx(tx: Tx, session: Session, input: { shopName: string; tagline: string; install: boolean; order: QrOrderSettings }) {
  const { on, online } = input.order;
  if (on && online !== "off" && !(await paymentAccountOf(tx, bidOf(session), online === "test" ? "test" : "live"))) throw new AppError(`Connect Razorpay's ${online === "test" ? "test" : "live"} keys first, in Online payments`, "order.online");
  const next = await patchSettings(tx, bidOf(session), () => input);
  await audit(tx, session, "business", bidOf(session), "qr_menu_settings", input);
  return next;
}

/** The installed app's icon: a square PNG made in the browser, or null for the drawn one. */
export async function setMenuIconTx(tx: Tx, session: Session, file: File | null) {
  const bid = bidOf(session);
  if (file && file.type !== "image/png") throw new AppError("The icon must be a PNG picture", "file");
  const key = file ? await uploadStoreImage(bid, "qrmenu", file) : null;
  let old: string | null = null;
  await patchSettings(tx, bid, (cur) => { old = cur.iconKey; return { iconKey: key }; });
  await audit(tx, session, "business", bid, "qr_menu_icon", { set: !!key });
  await dropStoreImages(bid, [old]);
  return { url: storeImageUrl(key) };
}

// ── Products on the menu ───────────────────────────────────────────────────────────────────────────────────────────

async function addItems(tx: Tx, bid: number, productIds: number[]) {
  const [{ n, max } = { n: 0, max: 0 }] = await tx.execute<{ n: number; max: number }>(sql`select count(*)::int as n, coalesce(max(sort_order), 0)::int as max from qr_menu_items where business_id = ${bid}`);
  if (Number(n) + productIds.length > MAX_MENU_ITEMS) throw new AppError(`The public menu holds ${MAX_MENU_ITEMS.toLocaleString("en")} products at most`);
  if (productIds.length) await tx.insert(s.qrMenuItems).values(productIds.map((productId, i) => ({ businessId: bid, productId, sortOrder: Number(max) + i + 1 }))).onConflictDoNothing();
}

/** Put products (or a whole category) on the public menu, last in their category. */
export async function addMenuItemsTx(tx: Tx, session: Session, input: { productIds: number[]; categoryId: number | null }) {
  const bid = bidOf(session);
  if (!input.productIds.length && !input.categoryId) throw new AppError("Pick at least one product");
  const which = input.categoryId ? sql`p.category_id = ${input.categoryId}` : sql`p.id = any(${`{${input.productIds.join(",")}}`}::bigint[])`;
  const ok = await tx.execute<{ id: number }>(sql`select p.id from products p where p.business_id = ${bid} and ${SELLABLE} and ${which}
    and not exists (select 1 from qr_menu_items m where m.product_id = p.id and m.business_id = ${bid}) order by p.name`);
  const ids = ok.map((r) => Number(r.id));
  await addItems(tx, bid, ids);
  await patchSettings(tx, bid, () => ({}));
  await audit(tx, session, "qr_menu", 0, "products_added", { count: ids.length, categoryId: input.categoryId });
  return ids;
}

/** "Show on public menu" from the product form and the product list: on = shown, off = hidden (its arrangement is kept). */
export async function setOnMenuTx(tx: Tx, session: Session, productIds: number[], on: boolean) {
  const bid = bidOf(session);
  const mine = (await tx.select({ id: s.products.id }).from(s.products).where(and(eq(s.products.businessId, bid), isNull(s.products.deletedAt), inArray(s.products.id, productIds)))).map((p) => p.id);
  if (!mine.length) throw new AppError("Those products were not found");
  const have = await tx.select({ productId: s.qrMenuItems.productId, on: s.qrMenuItems.isVisible }).from(s.qrMenuItems).where(and(eq(s.qrMenuItems.businessId, bid), inArray(s.qrMenuItems.productId, mine)));
  const flip = have.filter((h) => h.on !== on).map((h) => h.productId), fresh = on ? mine.filter((id) => !have.some((h) => h.productId === id)) : [];
  if (flip.length) await tx.update(s.qrMenuItems).set({ isVisible: on, updatedAt: new Date() }).where(and(eq(s.qrMenuItems.businessId, bid), inArray(s.qrMenuItems.productId, flip)));
  await addItems(tx, bid, fresh);
  if (flip.length + fresh.length) await audit(tx, session, "qr_menu", mine.length === 1 ? mine[0]! : 0, on ? "shown_on_menu" : "hidden_from_menu", { count: flip.length + fresh.length });
  return { changed: flip.length + fresh.length };
}

/** Whether a product shows on the public menu (the product form's switch). */
export async function isOnMenu(session: Session, productId: number) {
  const [m] = await (await getDb()).select({ on: s.qrMenuItems.isVisible }).from(s.qrMenuItems).where(and(eq(s.qrMenuItems.businessId, bidOf(session)), eq(s.qrMenuItems.productId, productId)));
  return !!m?.on;
}

export type ArrangementInput = {
  bar: "top" | "bottom"; look: "grid" | "list"; note: string; sections: MenuSection[];
  categories: Array<{ id: number; title: string; on: boolean }>;
  /** in order; only products already on the menu */
  items: Array<{ productId: number; title: string; description: string; on: boolean; popular: boolean; soldOut: boolean; hidden: number[]; sold: number[] }>;
  removed: number[];
  slides: number[];
};

/** Save the whole Arrange menu screen. Only rows that differ are written: each written row travels to the shop's PCs. */
export async function saveArrangementTx(tx: Tx, session: Session, input: ArrangementInput) {
  const bid = bidOf(session), today = localNow(session.business!.timeZone).date;
  await patchSettings(tx, bid, () => ({ bar: input.bar, look: input.look, note: input.note, sections: input.sections }));

  const catIds = input.categories.map((c) => c.id).filter((id) => id > 0);
  const mine = catIds.length ? new Set((await tx.select({ id: s.categories.id }).from(s.categories).where(and(eq(s.categories.businessId, bid), inArray(s.categories.id, catIds)))).map((c) => c.id)) : new Set<number>();
  const curCats = new Map((await tx.select().from(s.qrMenuCategories).where(eq(s.qrMenuCategories.businessId, bid))).map((c) => [c.categoryId, c]));
  for (const [i, c] of input.categories.entries()) {
    if (!mine.has(c.id)) continue;
    const want = { isVisible: c.on, title: c.title || null, sortOrder: i + 1 }, cur = curCats.get(c.id);
    if (!cur) await tx.insert(s.qrMenuCategories).values({ businessId: bid, categoryId: c.id, ...want });
    else if (cur.isVisible !== want.isVisible || cur.title !== want.title || cur.sortOrder !== want.sortOrder) await tx.update(s.qrMenuCategories).set({ ...want, updatedAt: new Date() }).where(eq(s.qrMenuCategories.id, cur.id));
  }

  const drop: Array<string | null> = [];
  if (input.removed.length) drop.push(...(await tx.delete(s.qrMenuItems).where(and(eq(s.qrMenuItems.businessId, bid), inArray(s.qrMenuItems.productId, input.removed))).returning({ k: s.qrMenuItems.imageKey })).map((r) => r.k));
  const cur = new Map((await tx.select().from(s.qrMenuItems).where(eq(s.qrMenuItems.businessId, bid)).for("update")).map((r) => [r.productId, r]));
  // a choice id must be one of the product's own
  const own = new Map((await tx.execute<{ product_id: number; ids: number[] }>(sql`select v.product_id, json_agg(v.id) as ids from variations v join qr_menu_items m on m.product_id = v.product_id and m.business_id = ${bid} where v.business_id = ${bid} group by v.product_id`)).map((r) => [Number(r.product_id), new Set(r.ids.map(Number))]));
  let changed = 0;
  for (const [i, x] of input.items.entries()) {
    const c = cur.get(x.productId), ids = own.get(x.productId);
    if (!c || !ids) continue;
    const sold = x.sold.filter((v) => ids.has(v)).sort((a, b) => a - b).map((v) => ({ id: v, on: today }));
    const want = { isVisible: x.on, isPopular: x.popular, title: x.title || null, description: x.description || null, sortOrder: i + 1, soldOutOn: x.soldOut ? today : null, hiddenVariationIds: x.hidden.filter((v) => ids.has(v)).sort((a, b) => a - b), soldOutVariations: sold };
    const same = c.isVisible === want.isVisible && c.isPopular === want.isPopular && c.title === want.title && c.description === want.description && c.sortOrder === want.sortOrder && c.soldOutOn === want.soldOutOn
      && String(c.hiddenVariationIds) === String(want.hiddenVariationIds) && c.soldOutVariations.map((v) => `${v.id}:${v.on}`).join() === sold.map((v) => `${v.id}:${v.on}`).join();
    if (same) continue;
    changed++;
    await tx.update(s.qrMenuItems).set({ ...want, updatedAt: new Date() }).where(eq(s.qrMenuItems.id, c.id));
  }
  for (const [i, id] of input.slides.entries()) await tx.update(s.qrMenuSlides).set({ sortOrder: i + 1, updatedAt: new Date() }).where(and(eq(s.qrMenuSlides.id, id), eq(s.qrMenuSlides.businessId, bid), sql`${s.qrMenuSlides.sortOrder} <> ${i + 1}`));
  await audit(tx, session, "qr_menu", 0, "arranged", { bar: input.bar, look: input.look, products: changed, removed: input.removed.length });
  await dropStoreImages(bid, drop);
  return { changed };
}

/** A product's picture for the menu, or null to go back to the product's own. */
export async function setItemImageTx(tx: Tx, session: Session, productId: number, file: File | null) {
  const bid = bidOf(session);
  const [m] = await tx.select({ id: s.qrMenuItems.id, key: s.qrMenuItems.imageKey }).from(s.qrMenuItems).where(and(eq(s.qrMenuItems.businessId, bid), eq(s.qrMenuItems.productId, productId))).for("update");
  if (!m) throw new AppError("That product isn't on the menu any more");
  const key = file ? await uploadStoreImage(bid, "qrmenu", file) : null;
  await tx.update(s.qrMenuItems).set({ imageKey: key, updatedAt: new Date() }).where(eq(s.qrMenuItems.id, m.id));
  await dropStoreImages(bid, [m.key]);
  return { url: storeImageUrl(key) };
}

// ── Offers slider and banner ───────────────────────────────────────────────────────────────────────────────────────

export type SlideInput = { id: number | null; kind: "slide" | "banner"; title: string; subtitle: string; linkType: "none" | "category" | "product"; linkId: number | null; startsOn: string | null; endsOn: string | null; isActive: boolean; file: File | null; noImage: boolean };

export async function saveSlideTx(tx: Tx, session: Session, input: SlideInput): Promise<ArrangedSlide> {
  const bid = bidOf(session);
  if (input.startsOn && input.endsOn && input.endsOn < input.startsOn) throw new AppError("It ends before it starts", "endsOn");
  if (input.linkType !== "none") {
    const t = input.linkType === "category" ? s.categories : s.products;
    const [hit] = input.linkId ? await tx.select({ id: t.id }).from(t).where(and(eq(t.id, input.linkId), eq(t.businessId, bid), isNull(t.deletedAt))) : [];
    if (!hit) throw new AppError(`Pick the ${input.linkType}`, "linkId");
  }
  const [cur] = input.id ? await tx.select().from(s.qrMenuSlides).where(and(eq(s.qrMenuSlides.id, input.id), eq(s.qrMenuSlides.businessId, bid))).for("update") : [];
  if (input.id && !cur) throw new AppError("That one was deleted");
  if (!input.file && !input.title && (input.noImage || !cur?.imageKey)) throw new AppError("Add a picture or a title", "title");
  const imageKey = input.file ? await uploadStoreImage(bid, "qrmenu", input.file) : input.noImage ? null : cur?.imageKey ?? null;
  const base = { kind: input.kind, imageKey, title: input.title || null, subtitle: input.subtitle || null, linkType: input.linkType, linkRef: input.linkType === "none" ? null : String(input.linkId), startsOn: input.startsOn, endsOn: input.endsOn, isActive: input.isActive };
  let row;
  if (cur) [row] = await tx.update(s.qrMenuSlides).set({ ...base, updatedAt: new Date() }).where(eq(s.qrMenuSlides.id, cur.id)).returning();
  else {
    const [{ n, max } = { n: 0, max: 0 }] = await tx.execute<{ n: number; max: number }>(sql`select count(*)::int as n, coalesce(max(sort_order), 0)::int as max from qr_menu_slides where business_id = ${bid}`);
    if (Number(n) >= MAX_SLIDES) throw new AppError(`${MAX_SLIDES} offers and banners at most. Delete one first.`);
    [row] = await tx.insert(s.qrMenuSlides).values({ businessId: bid, ...base, sortOrder: Number(max) + 1 }).returning();
  }
  await audit(tx, session, "qr_menu_slide", row!.id, cur ? "updated" : "created", { kind: base.kind, title: base.title });
  if (cur && cur.imageKey !== imageKey) await dropStoreImages(bid, [cur.imageKey]);
  return slideView(row!);
}

export async function deleteSlideTx(tx: Tx, session: Session, id: number) {
  const [r] = await tx.delete(s.qrMenuSlides).where(and(eq(s.qrMenuSlides.id, id), eq(s.qrMenuSlides.businessId, bidOf(session)))).returning({ key: s.qrMenuSlides.imageKey });
  if (!r) throw new AppError("That one was already deleted");
  await audit(tx, session, "qr_menu_slide", id, "deleted", {});
  await dropStoreImages(bidOf(session), [r.key]);
  return { id };
}

// ── Design ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const pictureMap = (st: QrMenuSettings) => new Map(st.pictures.map((p) => [p.name, storeImageUrl(p.key)!]));

/** What a pasted design would look like, cleaned. Writes nothing. */
export async function previewDesign(session: Session, source: string): Promise<DesignResult> {
  const [b] = await (await getDb()).select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bidOf(session)));
  return readDesign(source, pictureMap(qrMenuSettings(b?.settings as Record<string, unknown> | null)));
}

export async function listDesigns(session: Session) {
  const rows = await (await getDb()).select({ id: s.qrMenuDesigns.id, name: s.qrMenuDesigns.name, isLive: s.qrMenuDesigns.isLive, createdAt: s.qrMenuDesigns.createdAt, source: s.qrMenuDesigns.source, clean: s.qrMenuDesigns.clean })
    .from(s.qrMenuDesigns).where(eq(s.qrMenuDesigns.businessId, bidOf(session))).orderBy(desc(s.qrMenuDesigns.id)).limit(KEEP_DESIGNS + 1);
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

/** `use`: keep what is live, the standard design, an earlier one (its id), or the pasted `source` as a new one. */
export type DesignChoice = { use: "keep" | "standard" } | { use: "saved"; id: number } | { use: "source"; source: string };

export async function saveDesignTx(tx: Tx, session: Session, choice: DesignChoice, colors: MenuColors) {
  const bid = bidOf(session), d = s.qrMenuDesigns, mine = eq(d.businessId, bid);
  // the settings row is the lock for the whole design: two saves can't both be live
  const st = await patchSettings(tx, bid, () => ({ colors: menuColors(colors) }));
  let name: string | null = null, removed: string[] = [];
  if (choice.use !== "keep") {
    let id: number | null = null;
    if (choice.use === "saved") {
      const [row] = await tx.select({ id: d.id, name: d.name }).from(d).where(and(mine, eq(d.id, choice.id)));
      if (!row) throw new AppError("That design is no longer kept");
      id = row.id; name = row.name;
    } else if (choice.use === "source") {
      const r = readDesign(choice.source, pictureMap(st));
      if (!r.ok) throw new AppError(r.error, "source");
      const [row] = await tx.insert(d).values({ businessId: bid, name: r.name, version: r.version, source: choice.source.slice(0, 80_000), clean: r.clean, createdBy: session.user.id }).returning({ id: d.id });
      id = row!.id; name = r.name; removed = r.removed;
    }
    await tx.update(d).set({ isLive: false, updatedAt: new Date() }).where(and(mine, eq(d.isLive, true)));
    if (id) await tx.update(d).set({ isLive: true, updatedAt: new Date() }).where(and(mine, eq(d.id, id)));
    const keep = (await tx.select({ id: d.id }).from(d).where(mine).orderBy(desc(d.isLive), desc(d.id)).limit(KEEP_DESIGNS)).map((x) => x.id);
    if (keep.length) await tx.delete(d).where(and(mine, notInArray(d.id, keep)));
    // the page's sections follow the design's blocks (menuSections: new ones at the top, gone ones out)
    await patchSettings(tx, bid, (cur) => ({ sections: cur.sections }));
  }
  await audit(tx, session, "qr_menu", 0, "design", { use: choice.use, name, colors, removed });
  return { name, removed };
}

/** Upload a picture for designs to use as image:NAME. */
export async function addPictureTx(tx: Tx, session: Session, name: string, file: File) {
  const bid = bidOf(session);
  if (!PICTURE_NAME.test(name)) throw new AppError("Small letters, numbers and - only, like front-door", "name");
  const key = await uploadStoreImage(bid, "qrmenu", file);
  const st = await patchSettings(tx, bid, (cur) => {
    if (cur.pictures.some((p) => p.name === name)) throw new AppError("There is a picture with this name already", "name");
    if (cur.pictures.length >= MAX_PICTURES) throw new AppError(`${MAX_PICTURES} pictures at most. Delete one first.`);
    return { pictures: [...cur.pictures, { name, key }] };
  });
  await audit(tx, session, "qr_menu", 0, "picture_added", { name });
  return st.pictures.map((p) => ({ name: p.name, url: storeImageUrl(p.key)! }));
}

export async function removePictureTx(tx: Tx, session: Session, name: string) {
  const bid = bidOf(session);
  const [live] = await tx.select({ clean: s.qrMenuDesigns.clean }).from(s.qrMenuDesigns).where(and(eq(s.qrMenuDesigns.businessId, bid), eq(s.qrMenuDesigns.isLive, true)));
  let gone: string | null = null;
  const st = await patchSettings(tx, bid, (cur) => {
    gone = cur.pictures.find((p) => p.name === name)?.key ?? null;
    if (gone && live && JSON.stringify(live.clean).includes(gone)) throw new AppError("The design guests see now uses this picture. Change the design first.");
    return { pictures: cur.pictures.filter((p) => p.name !== name) };
  });
  await audit(tx, session, "qr_menu", 0, "picture_removed", { name });
  await dropStoreImages(bid, [gone]);
  return st.pictures.map((p) => ({ name: p.name, url: storeImageUrl(p.key)! }));
}

// ── Tables and codes ───────────────────────────────────────────────────────────────────────────────────────────────

const T = s.tables_;
/** A person who works in some branches only sees and changes those branches' tables. */
const myTables = (session: Session): SQL => and(eq(T.businessId, bidOf(session)), isNull(T.deletedAt), can(session, "location.access_all") ? undefined : inArray(T.locationId, session.locationIds.length ? session.locationIds : [-1]))!;

export async function menuLocations(session: Session) {
  const rows = await (await getDb()).select({ id: s.locations.id, name: s.locations.name }).from(s.locations)
    .where(and(eq(s.locations.businessId, bidOf(session)), eq(s.locations.isActive, true), eq(s.locations.switchedOff, false))).orderBy(asc(s.locations.id));
  return can(session, "location.access_all") ? rows : rows.filter((l) => session.locationIds.includes(l.id));
}

export async function listTables(session: Session) {
  return (await getDb()).select({ id: T.id, name: T.name, kind: T.kind, locationId: T.locationId, token: T.qrToken, enabled: T.qrEnabled,
    priceGroupId: T.priceGroupId, priceGroup: s.priceGroups.name, agentId: T.agentId, agent: sql<string | null>`trim(${s.users.firstName} || ' ' || coalesce(${s.users.lastName}, ''))` }).from(T)
    .leftJoin(s.priceGroups, eq(s.priceGroups.id, T.priceGroupId)).leftJoin(s.users, eq(s.users.id, T.agentId))
    .where(and(myTables(session), eq(T.isActive, true))).orderBy(asc(T.locationId), desc(T.kind), asc(T.sortOrder), asc(T.id));
}
export type MenuTable = Awaited<ReturnType<typeof listTables>>[number];

async function insertTables(tx: Tx, session: Session, kind: "table" | "area", locationId: number, names: string[]) {
  const bid = bidOf(session), link = await linkBusiness(tx, bid);
  const [{ max } = { max: 0 }] = await tx.execute<{ max: number }>(sql`select coalesce(max(sort_order), 0)::int as max from tables_ where business_id = ${bid}`);
  await tx.insert(T).values(names.map((name, i) => ({ businessId: bid, locationId, name, kind, qrToken: publicToken(link, newId()), sortOrder: Number(max) + i + 1 })));
  await patchSettings(tx, bid, () => ({}));
  await audit(tx, session, "qr_table", 0, "added", { kind, names });
  return { added: names.length };
}

/** Add one table / area by name, or many: "Table" 1 to 20 (names already there are skipped). */
export async function addTablesTx(tx: Tx, session: Session, input: { kind: "table" | "area"; locationId: number; name: string; from: number | null; to: number | null }) {
  if (!(await menuLocations(session)).some((l) => l.id === input.locationId)) throw new AppError("Pick one of your shops", "locationId");
  // two people adding at once would make the same names: the business row is the lock
  await tx.execute(sql`select id from businesses where id = ${bidOf(session)} for update`);
  const have = (await tx.select({ name: T.name }).from(T).where(and(eq(T.businessId, bidOf(session)), eq(T.locationId, input.locationId), isNull(T.deletedAt)))).map((t) => t.name);
  if (have.length >= 500) throw new AppError("500 tables and areas at most in one shop");
  if (input.from != null && input.to != null) {
    if (input.to < input.from) throw new AppError("The last number is below the first", "to");
    if (input.to - input.from >= 200) throw new AppError("200 at once at most", "to");
    const names = tableNames(input.name, input.from, input.to, have);
    if (!names.length) throw new AppError("All of these are there already", "to");
    return insertTables(tx, session, input.kind, input.locationId, names);
  }
  if (!input.name) throw new AppError("Type a name", "name");
  if (have.some((n) => n.trim().toLowerCase() === input.name.toLowerCase())) throw new AppError("There is one with this name already", "name");
  return insertTables(tx, session, input.kind, input.locationId, [input.name]);
}

export async function saveTableTx(tx: Tx, session: Session, input: { id: number; name: string; kind: "table" | "area"; enabled: boolean }) {
  const [t] = await tx.select().from(T).where(and(myTables(session), eq(T.id, input.id), sql`${T.kind} <> 'link'`)).for("update");
  if (!t) throw new AppError("That table was deleted");
  const [dup] = await tx.select({ id: T.id }).from(T).where(and(eq(T.businessId, t.businessId), eq(T.locationId, t.locationId), isNull(T.deletedAt), sql`lower(${T.name}) = lower(${input.name})`, sql`${T.id} <> ${t.id}`)).limit(1);
  if (dup) throw new AppError("There is one with this name already", "name");
  await tx.update(T).set({ name: input.name, kind: input.kind, qrEnabled: input.enabled }).where(eq(T.id, t.id));
  await audit(tx, session, "qr_table", t.id, "updated", { name: input.name, kind: input.kind, enabled: input.enabled });
  return { id: t.id };
}

/** What a link can carry: the price groups in use, and the sales agents that can be picked on a bill. */
export async function linkOptions(session: Session) {
  const [groups, agents] = await Promise.all([
    (await getDb()).select({ id: s.priceGroups.id, name: s.priceGroups.name }).from(s.priceGroups).where(and(eq(s.priceGroups.businessId, bidOf(session)), eq(s.priceGroups.isActive, true), isNull(s.priceGroups.deletedAt))).orderBy(asc(s.priceGroups.name)),
    agentOptions(session),
  ]);
  return { groups, agents };
}

/** docs/41 §4a — add (`id` null) or change a menu link. What it already carries may stay, even if it can't be picked any more. */
export async function saveLinkTx(tx: Tx, session: Session, input: { id: number | null; name: string; locationId: number; priceGroupId: number | null; agentId: number | null; enabled: boolean }) {
  const bid = bidOf(session);
  if (!(await menuLocations(session)).some((l) => l.id === input.locationId)) throw new AppError("Pick one of your shops", "locationId");
  // two people saving at once could take the same name: the business row is the lock
  await tx.execute(sql`select id from businesses where id = ${bid} for update`);
  const [was] = input.id ? await tx.select().from(T).where(and(myTables(session), eq(T.id, input.id), eq(T.kind, "link"))) : [];
  if (input.id && !was) throw new AppError("That link was deleted");
  const { groups, agents } = await linkOptions(session);
  if (input.priceGroupId && input.priceGroupId !== was?.priceGroupId && !groups.some((g) => g.id === input.priceGroupId)) throw new AppError("Pick a price group from the list", "priceGroupId");
  if (input.agentId && input.agentId !== was?.agentId && !agents.some((a) => a.id === input.agentId)) throw new AppError("Pick a sales agent from the list", "agentId");
  const have = await tx.select({ id: T.id, name: T.name }).from(T).where(and(eq(T.businessId, bid), eq(T.locationId, input.locationId), isNull(T.deletedAt)));
  if (have.some((t) => t.id !== input.id && t.name.trim().toLowerCase() === input.name.toLowerCase())) throw new AppError("There is a table, area or link with this name already", "name");
  if (!was && have.length >= 500) throw new AppError("500 tables, areas and links at most in one shop");
  const values = { name: input.name, locationId: input.locationId, priceGroupId: input.priceGroupId, agentId: input.agentId, qrEnabled: input.enabled };
  const [t] = was ? await tx.update(T).set(values).where(eq(T.id, was.id)).returning({ id: T.id, token: T.qrToken })
    : await tx.insert(T).values({ ...values, businessId: bid, kind: "link", qrToken: publicToken(await linkBusiness(tx, bid), newId()) }).returning({ id: T.id, token: T.qrToken });
  if (!was) await patchSettings(tx, bid, () => ({}));
  await audit(tx, session, "qr_table", t!.id, was ? "updated" : "added", { kind: "link", ...input });
  return t!;
}

/** A new code: the printed one stops working at once. */
export async function newTableCodeTx(tx: Tx, session: Session, id: number) {
  const token = publicToken(await linkBusiness(tx, bidOf(session)), newId());
  const [t] = await tx.update(T).set({ qrToken: token }).where(and(myTables(session), eq(T.id, id))).returning({ id: T.id, name: T.name });
  if (!t) throw new AppError("That table was deleted");
  await audit(tx, session, "qr_table", id, "new_code", { name: t.name });
  return { token };
}

export async function deleteTableTx(tx: Tx, session: Session, id: number) {
  const [t] = await tx.update(T).set({ deletedAt: new Date(), qrToken: null }).where(and(myTables(session), eq(T.id, id))).returning({ name: T.name });
  if (!t) throw new AppError("That table was already deleted");
  await audit(tx, session, "qr_table", id, "deleted", { name: t.name });
  return { id };
}
