import { and, eq, isNull, or } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import type { Session } from "@/lib/auth/session";
import { supplierBillRule, type SupplierBillRule } from "@/lib/supplier-bill";
import { myAccountsWhere } from "@/lib/auth/locations";
export type { SupplierBillRule };

export async function purchaseFormOptions(session: Session) {
  const db = await getDb(); const bid = session.business!.id;
  const [suppliers, locs, taxCatsRaw, { methods, accounts }] = await Promise.all([
    db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile }).from(s.contacts).where(and(eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isActive, true), eq(s.contacts.isDefault, false), or(eq(s.contacts.kind, "supplier"), eq(s.contacts.kind, "both")))).orderBy(s.contacts.displayName),
    db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt))).orderBy(s.locations.id),
    db.select({ id: s.taxCategories.id, name: s.taxCategories.name, rate: s.taxCategories.nominalRate }).from(s.taxCategories).where(and(eq(s.taxCategories.businessId, bid), isNull(s.taxCategories.deletedAt), eq(s.taxCategories.isActive, true))).orderBy(s.taxCategories.name),
    paymentOptions(session),
  ]);
  const locations = session.permissions.has("location.access_all") ? locs : locs.filter((l) => session.locationIds.includes(l.id));
  const taxCats = taxCatsRaw.map((c) => ({ ...c, rate: Number(c.rate) }));
  return { suppliers, locations, taxCats, methods, accounts, billRule: supplierBillRule(session.business!.settings), defaultLocationId: session.user.defaultLocationId ?? locations[0]?.id ?? null, sym: session.business!.currencySymbol };
}

/** Active payment methods and open accounts — what a payment sheet needs, without the rest of a document form. */
export async function paymentOptions(session: Session) {
  const db = await getDb(); const bid = session.business!.id;
  const [methods, accounts] = await Promise.all([
    db.select({ id: s.paymentMethods.id, name: s.paymentMethods.name, kind: s.paymentMethods.kind, defaultAccountId: s.paymentMethods.defaultAccountId, accountTypeId: s.paymentMethods.accountTypeId, allowedInPurchase: s.paymentMethods.allowedInPurchase }).from(s.paymentMethods).where(and(eq(s.paymentMethods.businessId, bid), isNull(s.paymentMethods.deletedAt), eq(s.paymentMethods.isActive, true))).orderBy(s.paymentMethods.sortOrder),
    db.select({ id: s.paymentAccounts.id, name: s.paymentAccounts.name, accountTypeId: s.paymentAccounts.accountTypeId, accountTypeName: s.accountTypes.name }).from(s.paymentAccounts).leftJoin(s.accountTypes, eq(s.accountTypes.id, s.paymentAccounts.accountTypeId)).where(and(eq(s.paymentAccounts.businessId, bid), myAccountsWhere(session), isNull(s.paymentAccounts.deletedAt), eq(s.paymentAccounts.isClosed, false))).orderBy(s.paymentAccounts.name),
  ]);
  return { methods, accounts };
}
