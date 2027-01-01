import "server-only";
import { z } from "zod";
import { can, type Session } from "@/lib/auth/session";
import { paymentOptions } from "@/lib/services/purchase-options";
import { productFormOptions } from "@/lib/services/products";
import { inventoryOptions } from "@/lib/services/inventory";
import { assetOptions, expenseOptions } from "@/lib/services/expenses";
import { contactFormOptions } from "@/lib/services/options";
import { repairFormOptions } from "@/lib/services/repair-options";
import { transferBranches } from "@/lib/services/repair-transfer";
import { rentalOptions } from "@/lib/services/rental-queries";
import type { CatalogEntry } from "./catalog";

/**
 * docs/26 slice 3 — the pick lists a change needs (payment methods, units, tax rates, categories, reasons …), from the
 * same loaders the forms use, each behind the permissions of the screens that show it. Ids only go in; never invent one.
 */
type List = { perms: string[]; module?: string; load: (s: Session) => Promise<unknown> };

const SELL_OR_BUY = ["sale.create", "sale.add_payment", "purchase.create", "purchase.add_payment", "expense.create", "expense.pay", "payment.pay_contact_due", "payment.refund", "payment.create", "repair.create", "repair.deliver", "rental.handover", "rental.bill", "used_devices.buy"];
const PRODUCT = ["product.create", "product.update", "sale.create", "purchase.create"];
const product = (key: "units" | "brands" | "categories" | "taxCats" | "priceGroups" | "stations") => async (s: Session) => (await productFormOptions(s))[key];

const LISTS: Record<string, List> = {
  payment_methods: { perms: SELL_OR_BUY, load: async (s) => (await paymentOptions(s)).methods.map((m) => ({ ...m, note: m.kind === "credit" ? "not money: means 'on credit' — leave payments empty instead" : undefined })) },
  payment_accounts: { perms: SELL_OR_BUY, load: async (s) => (await paymentOptions(s)).accounts },
  units: { perms: PRODUCT, load: product("units") },
  brands: { perms: PRODUCT, load: product("brands") },
  categories: { perms: PRODUCT, load: product("categories") },
  tax_categories: { perms: PRODUCT, load: product("taxCats") },
  price_groups: { perms: [...PRODUCT, "contact.customer.create", "contact.customer.update"], load: product("priceGroups") },
  customer_groups: { perms: ["contact.customer.create", "contact.customer.update"], load: async (s) => (await contactFormOptions(s.business!.id)).customerGroups.map((g) => ({ id: Number(g.value), name: g.label })) },
  expense_categories: { perms: ["expense.create", "expense.update"], load: async (s) => (await expenseOptions(s)).categories },
  fixed_assets: { perms: ["expense.create", "expense.update"], load: (s) => assetOptions(s) },
  stock_adjustment_reasons: { perms: ["stock.adjust.create"], load: async (s) => (await inventoryOptions(s)).reasons.map((r) => ({ id: r.id, name: r.name, direction: r.direction })) },
  technicians: { perms: ["repair.create", "repair.assign_technician"], module: "repair", load: async (s) => (await repairFormOptions(s)).users },
  transfer_branches: { perms: ["repair.transfer"], module: "repair", load: (s) => transferBranches(s) },
  rental_fleets: { perms: ["rental.create"], module: "rental", load: async (s) => (await rentalOptions(s)).fleets },
};

/** The lists this user may read (the module on, any one of the permissions). */
export const visibleLists = (s: Session) => Object.entries(LISTS).filter(([, l]) => (!l.module || s.business?.enabledModules?.[l.module]) && l.perms.some((p) => can(s, p))).map(([k]) => k);

export const OPTIONS_ENTRY: CatalogEntry = {
  name: "options.list", kind: "read",
  permission: [...new Set(Object.values(LISTS).flatMap((l) => l.perms))],
  description: `The ids a change needs: ${Object.keys(LISTS).join(", ")}. Locations and today's date are in get_current_user.`,
  input: z.object({ list: z.enum(Object.keys(LISTS) as [string, ...string[]]) }) as unknown as CatalogEntry["input"],
  run: async (s, q) => {
    const key = String(q.list);
    if (!visibleLists(s).includes(key)) return { error: `Your role can't use the ${key.replace(/_/g, " ")} list.` };
    return { list: key, items: await LISTS[key]!.load(s) };
  },
};
