import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { businessOfPublicToken, PUBLIC_TOKEN_RE, TenantUnavailableError, withBusiness } from "@/lib/db/tenant";
import { requestCache } from "@/lib/request-cache";
import { isDesktop } from "@/lib/runtime";
import { planModules } from "@/lib/platform/subscription";
import { storeSettings } from "@/lib/store/rules";
import { businessStanding, StoreApiError } from "@/lib/store/api";
import { businessClosed } from "@/lib/errors";
import { guestMenu, qrMenuSettings, withGroupPrices, type GuestMenuData, type QrMenuSettings } from "@/lib/qr-menu/rules";
import { payments, type QrOrderSettings, type QrPayment } from "@/lib/qr-menu/order";
import { shopOpen } from "@/lib/order-alerts";
import type { Me } from "@/lib/qr-menu/me";
import { matchCustomer } from "@/lib/store/customers";
import { businessCountry, type CountryRow } from "@/lib/countries";
import { arrangedMenu, groupPricesOf } from "./qr-menu";
import { paymentAccountOf } from "./online-pay";

/**
 * docs/41 — what a guest gets for `/m/<token>`. The token names the business and is a table's code, or the menu's own
 * address (what an installed menu opens). Only what `guestMenu()` lets through leaves the server.
 */
export type GuestPage =
  | { kind: "menu"; businessId: number; token: string; table: string | null; /** a link to share: no table to name, orders are picked up */ link: boolean; install: boolean; menu: GuestMenuData; order: OrderAsk | null; /** signed in on this browser (docs/41 §6a) */ me: Me | null; tz: string }
  /** the code is real but nothing is to be shown: this table is off, or the shop's menu is */
  | { kind: "closed"; shop: string | null; why: "table" | "link" | "shop" };

export type PhoneCountry = Pick<CountryRow, "name" | "dialCode" | "phoneValidation">;
/** What the cart asks for; null = the shop takes no orders from its menu. */
export type OrderAsk = Pick<QrOrderSettings, "name" | "phone" | "cancel"> & { /** the business's country: how a phone number is written and checked */ country: PhoneCountry; payments: QrPayment[]; /** outside the shop's hours */ closed: boolean; /** totals to whole units, as the bill will be */ round: boolean; /** paying online charges nobody (test keys) */ test: boolean; /** the key a browser needs to get messages; null = don't offer them */ push: string | null; /** ask about offers too */ offers: boolean };

export type Place = { businessId: number; shop: string; countryId: number | null; settings: QrMenuSettings; all: Record<string, unknown>; tz: string; table: { id: number; name: string; enabled: boolean; locationId: number; link: boolean; group: { id: number; name: string } | null; agentId: number | null } | null; modules: Record<string, boolean> | null };

/** Where a token leads, inside that business's database; null = not a code (or one replaced by a new one). */
export async function placeOf(bid: number, token: string): Promise<Place | "off" | null> {
  const db = await getDb();
  const [b] = await db.select({ name: s.businesses.name, settings: s.businesses.settings, modules: s.businesses.enabledModules, countryId: s.businesses.countryId, tz: s.businesses.timeZone }).from(s.businesses).where(eq(s.businesses.id, bid));
  if (!b) return null;
  const settings = qrMenuSettings(b.settings as Record<string, unknown> | null);
  const [t] = await db.select({ id: s.tables_.id, name: s.tables_.name, enabled: s.tables_.qrEnabled, locationId: s.tables_.locationId, kind: s.tables_.kind, agentId: s.tables_.agentId, groupId: s.priceGroups.id, group: s.priceGroups.name }).from(s.tables_)
    // a price group switched off or deleted since: the link goes on, at the normal prices
    .leftJoin(s.priceGroups, and(eq(s.priceGroups.id, s.tables_.priceGroupId), eq(s.priceGroups.isActive, true), isNull(s.priceGroups.deletedAt)))
    .where(and(eq(s.tables_.businessId, bid), eq(s.tables_.qrToken, token), isNull(s.tables_.deletedAt), eq(s.tables_.isActive, true)));
  if (!t && settings.shopToken !== token) return null;
  const sub = await businessStanding(bid);
  return planModules(b.modules ?? {}, sub.features).qr_menu ? { businessId: bid, shop: b.name, countryId: b.countryId, settings, all: (b.settings ?? {}) as Record<string, unknown>, tz: b.tz ?? "Asia/Kolkata", modules: b.modules, table: t ? { id: t.id, name: t.name, enabled: t.enabled, locationId: t.locationId, link: t.kind === "link", group: t.groupId ? { id: t.groupId, name: t.group! } : null, agentId: t.agentId } : null } : "off";
}

/** Run `fn` inside the business a token names; "off" = its menu is not available. */
export async function open<T>(token: string, fn: (bid: number) => Promise<T>): Promise<T | "off" | null> {
  const bid = isDesktop() || token.length > 60 || !PUBLIC_TOKEN_RE.test(token) ? null : businessOfPublicToken(token);
  if (!bid || !Number.isSafeInteger(bid)) return null;
  try { return await withBusiness(bid, () => fn(bid)); } catch (e) {
    // the shop is switched off, its plan has ended, or its database is moving: say "not available", nothing more
    if (e instanceof StoreApiError || e instanceof TenantUnavailableError || businessClosed(e)) return "off";
    throw e;
  }
}

/** Outside the opening hours, when the shop only takes orders inside them. */
export const closedNow = (p: Place, at = new Date()) => p.settings.order.shopHours && !shopOpen(storeSettings(p.all).hours, at, p.tz);
/** The ways to pay now: online only while the shop's Razorpay keys are there. */
export async function waysToPay(p: Place): Promise<QrPayment[]> {
  const o = p.settings.order, ways = payments(o);
  if (o.online === "off" || (await paymentAccountOf(await getDb(), p.businessId, modeOf(o)))) return ways;
  return ways.filter((w) => w !== "online");
}
export const modeOf = (o: Pick<QrOrderSettings, "online">) => (o.online === "test" ? "test" as const : "live" as const);
const askOf = async (p: Place): Promise<OrderAsk | null> => {
  const o = p.settings.order, ways = o.on ? await waysToPay(p) : [], { name, dialCode, phoneValidation } = businessCountry(p);
  return ways.length ? { name: o.name, phone: o.phone, country: { name, dialCode, phoneValidation }, cancel: o.cancel, payments: ways, closed: closedNow(p), round: (p.all.pos as { round_to_whole?: unknown } | undefined)?.round_to_whole === true, test: o.online === "test", push: o.notify ? (await (await import("./push")).pushKeys())?.publicKey ?? null : null, offers: o.notify && o.offers } : null;
};

/** The price group's prices of a signed-in guest. */
async function pricesFor(bid: number, me: Me) {
  const db = await getDb(), [b] = await db.select().from(s.businesses).where(eq(s.businesses.id, bid));
  const c = await matchCustomer(db, bid, me.phone, businessCountry(b!).dialCode, false);
  return c && c !== "blocked" ? (await groupPricesOf(db, bid, c.id))?.prices ?? null : null;
}

/** `who`: what this browser's cookie says; not used while the shop takes no orders or asks no phone number. */
export async function guestPage(token: string, who: Me | null = null): Promise<GuestPage | null> {
  const r = await open(token, async (bid): Promise<GuestPage | "off" | null> => {
    const p = await placeOf(bid, token);
    if (!p || p === "off") return p;
    if (p.table && !p.table.enabled) return { kind: "closed", shop: p.settings.shopName || p.shop, why: p.table.link ? "link" : "table" };
    const a = await arrangedMenu(bid, null, p.table?.group);
    const order = await askOf(p), me = order && order.phone !== "off" ? who : null, own = me && await pricesFor(bid, me), menu = guestMenu({ ...a, design: a.design?.clean ?? null });
    return { kind: "menu", businessId: bid, token, table: p.table?.name ?? null, link: p.table?.link ?? false, install: a.settings.install, menu: own ? withGroupPrices(menu, own) : menu, order, me, tz: p.tz };
  });
  return r === "off" ? { kind: "closed", shop: null, why: "shop" } : r;
}

/** The shop behind a token, for its manifest and icon. */
export const guestShop = requestCache(async (token: string) => {
  const r = await open(token, (bid) => placeOf(bid, token));
  return r === "off" || !r ? null : { businessId: r.businessId, name: r.settings.shopName || r.shop, settings: r.settings, link: r.table?.link ?? false };
});
