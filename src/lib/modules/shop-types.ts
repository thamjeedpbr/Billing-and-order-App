import { normaliseEnabled, OPTIONAL_MODULES } from "./registry";

/**
 * The kind of shop chosen when a business is created (docs/25 §3.1). Only a preset: it switches modules on and adds a
 * few starter categories; everything stays editable afterwards and nothing reads `businesses.shop_type` later.
 * Modules that are not built yet (repair, used_devices, rental — docs/25 M1–M3) are listed already and simply skipped
 * until they join the registry.
 */
export const SHOP_TYPES = {
  general: { label: "Shop", desc: "Retail or wholesale counter", modules: ["kitchen", "printer", "delivery"], categories: [] },
  restaurant: { label: "Restaurant / food counter", desc: "Kitchen screens, tokens, delivery", modules: ["kitchen", "printer", "delivery"], categories: [] },
  mobile_shop: { label: "Mobile shop", desc: "Phones by IMEI, repairs, used phones", modules: ["repair", "used_devices", "printer", "commissions"], categories: ["Mobiles", "Accessories", "Spares", "Services"] },
  repair_centre: { label: "Repair centre", desc: "Repair jobs, spares, technicians", modules: ["repair", "printer", "commissions"], categories: ["Spares", "Services"] },
  rental: { label: "Rental shop", desc: "Rent out items by the hour, day or month", modules: ["rental", "printer", "delivery"], categories: ["Rental items", "Add-ons"] },
  // docs/35: fresh sections with label scales (vegetables, fruit, meat, fish)
  supermarket: { label: "Supermarket / hypermarket", desc: "Fresh sections with label scales, groceries", modules: ["scales", "printer", "delivery"], categories: ["Vegetables", "Fruits", "Meat & fish", "Groceries"] },
  used_phones: { label: "Used-phone dealer", desc: "Buy, refurbish and resell phones", modules: ["used_devices", "repair", "printer"], categories: ["Used mobiles", "Spares", "Accessories"] },
} as const satisfies Record<string, { label: string; desc: string; modules: readonly string[]; categories: readonly string[] }>;

export type ShopType = keyof typeof SHOP_TYPES;
export const SHOP_TYPE_KEYS = Object.keys(SHOP_TYPES) as [ShopType, ...ShopType[]];

/** The module switches a shop type starts with, limited to modules that exist today. */
export function shopTypeModules(type: ShopType): Record<string, boolean> {
  const want = new Set<string>(SHOP_TYPES[type].modules);
  return normaliseEnabled(Object.fromEntries(OPTIONAL_MODULES.map((m) => [m, want.has(m)])));
}
