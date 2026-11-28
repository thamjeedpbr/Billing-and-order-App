import { and, eq, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { can, type Session } from "@/lib/auth/session";
import { saleUiSettings } from "@/lib/sale-settings";
import { customerBalanceSql } from "./customer-balance";
import { agentOptions } from "./commissions";
import { myAccountsWhere } from "@/lib/auth/locations";

export type CustomerOption = {
  id: number;
  name: string;
  mobile: string | null;
  isDefault: boolean;
  creditLimit: string | null;
  due: string;
  /** the customer's price group, else their customer group's — the bill switches to it when they are picked */
  priceGroupId?: number | null;
};

export async function saleFormOptions(session: Session) {
  const db = await getDb();
  const bid = session.business!.id;
  const [customers, locs, taxCatsRaw, methods, accounts, priceGroups, walkIn] = await Promise.all([
    db
      .select({
        id: s.contacts.id,
        name: s.contacts.displayName,
        mobile: s.contacts.mobile,
        isDefault: s.contacts.isDefault,
        creditLimit: s.contacts.creditLimit,
        priceGroupId: sql<number | null>`coalesce(${s.contacts.priceGroupId}, (select cg.price_group_id from customer_groups cg where cg.id = ${s.contacts.customerGroupId}))`,
        due: sql<string>`case when ${s.contacts.isDefault} then '0' else round(${customerBalanceSql(s.contacts.id)}, 2)::text end` /* = statement balance; negative = advance */,
      })
      .from(s.contacts)
      .where(
        and(
          eq(s.contacts.businessId, bid),
          isNull(s.contacts.deletedAt),
          eq(s.contacts.isActive, true),
          or(eq(s.contacts.kind, "customer"), eq(s.contacts.kind, "both"))
        )
      )
      .orderBy(s.contacts.displayName),

    db
      .select({ id: s.locations.id, name: s.locations.name })
      .from(s.locations)
      .where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt)))
      .orderBy(s.locations.id),

    db
      .select({ id: s.taxCategories.id, name: s.taxCategories.name, rate: s.taxCategories.nominalRate })
      .from(s.taxCategories)
      .where(and(eq(s.taxCategories.businessId, bid), isNull(s.taxCategories.deletedAt), eq(s.taxCategories.isActive, true)))
      .orderBy(s.taxCategories.name),

    db
      .select({
        id: s.paymentMethods.id,
        name: s.paymentMethods.name,
        kind: s.paymentMethods.kind,
        code: s.paymentMethods.code,
        defaultAccountId: s.paymentMethods.defaultAccountId,
        accountTypeId: s.paymentMethods.accountTypeId,
      })
      .from(s.paymentMethods)
      .where(and(eq(s.paymentMethods.businessId, bid), isNull(s.paymentMethods.deletedAt), eq(s.paymentMethods.isActive, true)))
      .orderBy(s.paymentMethods.sortOrder),

    db
      .select({
        id: s.paymentAccounts.id,
        name: s.paymentAccounts.name,
        accountTypeId: s.paymentAccounts.accountTypeId,
        accountTypeName: s.accountTypes.name,
      })
      .from(s.paymentAccounts)
      .leftJoin(s.accountTypes, eq(s.accountTypes.id, s.paymentAccounts.accountTypeId))
      .where(and(eq(s.paymentAccounts.businessId, bid), myAccountsWhere(session), isNull(s.paymentAccounts.deletedAt), eq(s.paymentAccounts.isClosed, false)))
      .orderBy(s.paymentAccounts.name),

    db
      .select({ id: s.priceGroups.id, name: s.priceGroups.name })
      .from(s.priceGroups)
      .where(and(eq(s.priceGroups.businessId, bid), isNull(s.priceGroups.deletedAt)))
      .orderBy(s.priceGroups.id),

    db
      .select({ id: s.contacts.id })
      .from(s.contacts)
      .where(and(eq(s.contacts.businessId, bid), eq(s.contacts.isDefault, true)))
      .limit(1),
  ]);

  const locations = session.permissions.has("location.access_all")
    ? locs
    : locs.filter((l) => session.locationIds.includes(l.id));
  const taxCats = taxCatsRaw.map((c) => ({ ...c, rate: Number(c.rate) }));

  return {
    ui: saleUiSettings(session.business!.settings),
    customers,
    locations,
    taxCats,
    methods,
    accounts,
    priceGroups,
    defaultLocationId: session.user.defaultLocationId ?? locations[0]?.id ?? null,
    walkInId: walkIn[0]?.id ?? null,
    sym: session.business!.currencySymbol,
    agents: await agentOptions(session),
    perms: {
      price: can(session, "pos.edit_price") || can(session, "sale.edit_price"),
      discount: can(session, "pos.discount") || can(session, "sale.edit_discount"),
      date: can(session, "sale.edit_date"),
    },
  };
}
