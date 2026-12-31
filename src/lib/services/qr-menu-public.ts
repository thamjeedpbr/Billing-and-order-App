import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { businessOfPublicToken, PUBLIC_TOKEN_RE, TenantUnavailableError, withBusiness } from "@/lib/db/tenant";
import { requestCache } from "@/lib/request-cache";
import { isDesktop } from "@/lib/runtime";
import { planModules } from "@/lib/platform/subscription";
import { businessStanding, StoreApiError } from "@/lib/store/api";
import { businessClosed } from "@/lib/errors";
import { guestMenu, qrMenuSettings, type GuestMenuData, type QrMenuSettings } from "@/lib/qr-menu/rules";
import { arrangedMenu } from "./qr-menu";

/**
 * docs/41 — what a guest gets for `/m/<token>`. The token names the business and is a table's code, or the menu's own
 * address (what an installed menu opens). Only what `guestMenu()` lets through leaves the server.
 */
export type GuestPage =
  | { kind: "menu"; businessId: number; token: string; table: string | null; install: boolean; menu: GuestMenuData }
  /** the code is real but nothing is to be shown: this table is off, or the shop's menu is */
  | { kind: "closed"; shop: string | null; why: "table" | "shop" };

type Place = { businessId: number; shop: string; settings: QrMenuSettings; table: { name: string; enabled: boolean } | null };

/** Where a token leads, inside that business's database; null = not a code (or one replaced by a new one). */
async function placeOf(bid: number, token: string): Promise<Place | "off" | null> {
  const db = await getDb();
  const [b] = await db.select({ name: s.businesses.name, settings: s.businesses.settings, modules: s.businesses.enabledModules }).from(s.businesses).where(eq(s.businesses.id, bid));
  if (!b) return null;
  const settings = qrMenuSettings(b.settings as Record<string, unknown> | null);
  const [t] = await db.select({ name: s.tables_.name, enabled: s.tables_.qrEnabled }).from(s.tables_)
    .where(and(eq(s.tables_.businessId, bid), eq(s.tables_.qrToken, token), isNull(s.tables_.deletedAt), eq(s.tables_.isActive, true)));
  if (!t && settings.shopToken !== token) return null;
  const sub = await businessStanding(bid);
  return planModules(b.modules ?? {}, sub.features).qr_menu ? { businessId: bid, shop: b.name, settings, table: t ?? null } : "off";
}

async function open<T>(token: string, fn: (bid: number) => Promise<T>): Promise<T | "off" | null> {
  const bid = isDesktop() || token.length > 60 || !PUBLIC_TOKEN_RE.test(token) ? null : businessOfPublicToken(token);
  if (!bid || !Number.isSafeInteger(bid)) return null;
  try { return await withBusiness(bid, () => fn(bid)); } catch (e) {
    // the shop is switched off, its plan has ended, or its database is moving: say "not available", nothing more
    if (e instanceof StoreApiError || e instanceof TenantUnavailableError || businessClosed(e)) return "off";
    throw e;
  }
}

export const guestPage = requestCache(async (token: string): Promise<GuestPage | null> => {
  const r = await open(token, async (bid): Promise<GuestPage | "off" | null> => {
    const p = await placeOf(bid, token);
    if (!p || p === "off") return p;
    if (p.table && !p.table.enabled) return { kind: "closed", shop: p.settings.shopName || p.shop, why: "table" };
    const a = await arrangedMenu(bid);
    return { kind: "menu", businessId: bid, token, table: p.table?.name ?? null, install: a.settings.install, menu: guestMenu({ ...a, design: a.design?.clean ?? null }) };
  });
  return r === "off" ? { kind: "closed", shop: null, why: "shop" } : r;
});

/** The shop behind a token, for its manifest and icon. */
export const guestShop = requestCache(async (token: string) => {
  const r = await open(token, (bid) => placeOf(bid, token));
  return r === "off" || !r ? null : { businessId: r.businessId, name: r.settings.shopName || r.shop, settings: r.settings };
});
