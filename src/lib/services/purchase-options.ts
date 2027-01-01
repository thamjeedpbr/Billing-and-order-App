import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import type { Session } from "@/lib/auth/session";
import { supplierBillRule, type SupplierBillRule } from "@/lib/supplier-bill";
import { myAccountsWhere } from "@/lib/auth/locations";
import { withBranchAccounts } from "./branch-accounts";
import { partyOptions } from "./party-options";
import { SHOP_ORDER, SHOP_PICK } from "@/lib/services/shop-pick";
export type { SupplierBillRule };

/**
 * What the purchase form needs. `suppliers` holds only the ones already on the form (`contactIds`): the picker
 * searches the rest on the server (party-options.ts). Pages that only take a payment want paymentSheetOptions.
 */
export async function purchaseFormOptions(session: Session, opts: { contactIds?: Array<number | null | undefined> } = {}) {
  const db = await getDb(); const bid = session.business!.id;
  const pinned = (opts.contactIds ?? []).filter((n): n is number => !!n);
  const [suppliers, locs, taxCatsRaw, { methods, accounts }] = await Promise.all([
    pinned.length ? partyOptions(session, "supplier", { ids: pinned, limit: 0 }) : Promise.resolve([]),
    db.select(SHOP_PICK).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt))).orderBy(...SHOP_ORDER),
    db.select({ id: s.taxCategories.id, name: s.taxCategories.name, rate: s.taxCategories.nominalRate }).from(s.taxCategories).where(and(eq(s.taxCategories.businessId, bid), isNull(s.taxCategories.deletedAt), eq(s.taxCategories.isActive, true))).orderBy(s.taxCategories.name),
    paymentOptions(session),
  ]);
  const locations = session.permissions.has("location.access_all") ? locs : locs.filter((l) => session.locationIds.includes(l.id));
  const taxCats = taxCatsRaw.map((c) => ({ ...c, rate: Number(c.rate) }));
  return { suppliers, locations, taxCats, methods, accounts, billRule: supplierBillRule(session.business!.settings), defaultLocationId: session.user.defaultLocationId ?? locations[0]?.id ?? null, sym: session.business!.currencySymbol };
}

/** A record page's payment / refund sheet: methods, accounts and the currency symbol — no contact lists. */
export async function paymentSheetOptions(session: Session, locationId?: number | null) {
  return { ...(await paymentOptions(session, locationId)), sym: session.business!.currencySymbol };
}

/**
 * Active payment methods and open accounts — what a payment sheet needs, without the rest of a document form.
 * `locationId` = the branch the money belongs to: its own accounts (branch-accounts.ts). Leave it out on a screen that
 * covers several branches: it calls payChoices with the row's or the picked branch.
 */
export async function paymentOptions(session: Session, locationId?: number | null) {
  const db = await getDb(); const bid = session.business!.id;
  const [methods, accounts] = await Promise.all([
    db.select({ id: s.paymentMethods.id, name: s.paymentMethods.name, kind: s.paymentMethods.kind, defaultAccountId: s.paymentMethods.defaultAccountId, accountTypeId: s.paymentMethods.accountTypeId, allowedInPurchase: s.paymentMethods.allowedInPurchase }).from(s.paymentMethods).where(and(eq(s.paymentMethods.businessId, bid), isNull(s.paymentMethods.deletedAt), eq(s.paymentMethods.isActive, true))).orderBy(s.paymentMethods.sortOrder),
    db.select({ id: s.paymentAccounts.id, name: s.paymentAccounts.name, accountTypeId: s.paymentAccounts.accountTypeId, accountTypeName: s.accountTypes.name }).from(s.paymentAccounts).leftJoin(s.accountTypes, eq(s.accountTypes.id, s.paymentAccounts.accountTypeId)).where(and(eq(s.paymentAccounts.businessId, bid), myAccountsWhere(session), isNull(s.paymentAccounts.deletedAt), eq(s.paymentAccounts.isClosed, false))).orderBy(s.paymentAccounts.name),
  ]);
  return withBranchAccounts(session, { methods, accounts }, locationId);
}
