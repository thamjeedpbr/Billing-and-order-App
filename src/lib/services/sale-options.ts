import { withBranchAccounts } from "./branch-accounts";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { can, type Session } from "@/lib/auth/session";
import { saleUiSettings } from "@/lib/sale-settings";
import { partyOptions } from "./party-options";
import { agentOptions } from "./commissions";
import { myAccountsWhere } from "@/lib/auth/locations";
import { SHOP_ORDER, SHOP_PICK } from "@/lib/services/shop-pick";

export type CustomerOption = {
  id: number;
  name: string;
  mobile: string | null;
  isDefault: boolean;
  creditLimit: string | null;
  due: string;
  /** the customer's price group, else their customer group's — the bill switches to it when they are picked */
  priceGroupId?: number | null;
  /** loyalty points (repair picker only): null = module off or not allowed to see them */
  points?: string | null;
  pointsMin?: number | null;
};

export async function saleFormOptions(session: Session, opts: { contactIds?: Array<number | null | undefined> } = {}) {
  const db = await getDb();
  const bid = session.business!.id;
  const [customers, locs, taxCatsRaw, methods, accounts, priceGroups, walkIn] = await Promise.all([
    // only walk-in and the customers already on the form: the picker searches the rest on the server (party-options.ts)
    partyOptions(session, "customer", { ids: opts.contactIds ?? [], limit: 1 }),

    db
      .select(SHOP_PICK)
      .from(s.locations)
      .where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt)))
      .orderBy(...SHOP_ORDER),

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
    ...(await withBranchAccounts(session, { methods, accounts })),
    priceGroups,
    defaultLocationId: session.user.defaultLocationId ?? locations[0]?.id ?? null,
    walkInId: walkIn[0]?.id ?? null,
    sym: session.business!.currencySymbol,
    agents: await agentOptions(session),
    perms: {
      price: can(session, "pos.edit_price") || can(session, "sale.edit_price"),
      discount: can(session, "pos.discount") || can(session, "sale.edit_discount"),
      date: can(session, "sale.edit_date"),
      batch: can(session, "sale.choose_batch"),
      /** a scanned barcode no item has is made a product in the background (modules/products.md §Scan to add) */
      addProduct: can(session, "product.create"),
    },
  };
}
