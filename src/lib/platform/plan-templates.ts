import { isModuleKey } from "@/lib/modules/registry";
import type { ShopType } from "@/lib/modules/shop-types";

/**
 * Starting points for Super admin › Plans › New (docs/19 §13, docs/25 §3.2). A template only fills the form — the super
 * admin sets the price, period and setups. `modules: null` = every module. Modules not built yet are dropped by
 * `templateModules` until they join the registry.
 */
export type PlanTemplate = { key: string; name: string; description: string; shopTypes: ShopType[]; modules: string[] | null; maxUsers: number | null; maxLocations: number | null };

export const PLAN_TEMPLATES: PlanTemplate[] = [
  { key: "shop", name: "Shop", description: "Billing, stock, purchases and accounts for one counter", shopTypes: ["general"], modules: ["printer"], maxUsers: 3, maxLocations: 2 },
  { key: "restaurant", name: "Restaurant", description: "Kitchen screens, tokens and delivery", shopTypes: ["restaurant"], modules: ["kitchen", "printer", "delivery"], maxUsers: 5, maxLocations: 2 },
  { key: "mobile_shop", name: "Mobile shop", description: "Phones by IMEI, repairs and used phones", shopTypes: ["mobile_shop"], modules: ["repair", "used_devices", "printer", "commissions"], maxUsers: 5, maxLocations: 2 },
  { key: "mobile_shop_pro", name: "Mobile shop Pro", description: "Everything a mobile shop needs, plus rentals and van sales", shopTypes: ["mobile_shop"], modules: ["repair", "used_devices", "rental", "printer", "commissions", "lanes", "lane_reports"], maxUsers: 15, maxLocations: 3 },
  { key: "repair_centre", name: "Repair centre", description: "Repair jobs, spares and technicians", shopTypes: ["repair_centre"], modules: ["repair", "printer", "commissions"], maxUsers: 5, maxLocations: 2 },
  { key: "rental_shop", name: "Rental shop", description: "Rent out items by the hour, day or month", shopTypes: ["rental"], modules: ["rental", "printer", "delivery"], maxUsers: 5, maxLocations: 2 },
  { key: "used_phones", name: "Used-phone dealer", description: "Buy, refurbish and resell phones", shopTypes: ["used_phones"], modules: ["used_devices", "repair", "printer"], maxUsers: 3, maxLocations: 2 },
  { key: "everything", name: "Everything", description: "Every module, any number of users", shopTypes: [], modules: null, maxUsers: null, maxLocations: null },
];

/** A template's modules that exist today (null stays null = every module). */
export function templateModules(t: PlanTemplate): string[] | null {
  return t.modules ? t.modules.filter(isModuleKey) : null;
}
