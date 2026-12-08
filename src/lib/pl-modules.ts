/**
 * Profit by module (docs/mockups/pl-by-module.html): the Profit & loss report's "By module" tab splits income, cost of
 * goods and costs into the shop's lines of business. Client-safe: labels, the module gate and the split setting.
 */
export const PL_MODULES = ["shop", "repair", "used", "rental"] as const;
export type PlModule = (typeof PL_MODULES)[number];

export const PL_MODULE_LABELS: Record<PlModule, string> = { shop: "Shop sales", repair: "Repairs", used: "Used phones", rental: "Rentals" };
/** The `businesses.enabled_modules` key a line needs; the shop is always there. */
export const PL_MODULE_GATE: Record<PlModule, string | null> = { shop: null, repair: "repair", used: "used_devices", rental: "rental" };
/** Where a module's line links to (its own report). */
export const PL_MODULE_REPORT: Record<PlModule, { label: string; href: string }> = {
  shop: { label: "Profit by item", href: "/reports/sales-profit" },
  repair: { label: "Repair reports", href: "/reports?find=repair" },
  used: { label: "Used devices report", href: "/reports/used-devices" },
  rental: { label: "Rental reports", href: "/reports?find=rental" },
};

export const isPlModule = (v: unknown): v is PlModule => typeof v === "string" && (PL_MODULES as readonly string[]).includes(v);

/** The modules this business has switched on, shop first. */
export function plModulesOn(enabled: Record<string, boolean> | null | undefined): PlModule[] {
  return PL_MODULES.filter((m) => { const g = PL_MODULE_GATE[m]; return !g || !!enabled?.[g]; });
}

/** How costs nobody is tagged to (rent, power, the pay of whole-business staff) are shared out. */
export const PL_SPLIT_RULES = ["income", "gross", "fixed", "none"] as const;
export type PlSplitRule = (typeof PL_SPLIT_RULES)[number];
export const PL_SPLIT_LABELS: Record<PlSplitRule, string> = { income: "Share of income", gross: "Share of gross profit", fixed: "Fixed percentages", none: "Don't split" };
/** `businesses.settings.plModules` */
export type PlSplitSettings = { split?: PlSplitRule; fixed?: Partial<Record<PlModule, number>> };

export function plSplitSettings(b: { settings?: unknown } | null | undefined): Required<Pick<PlSplitSettings, "split">> & PlSplitSettings {
  const x = (((b?.settings ?? {}) as Record<string, unknown>).plModules ?? {}) as PlSplitSettings;
  return { ...x, split: (PL_SPLIT_RULES as readonly string[]).includes(x.split ?? "") ? x.split! : "income" };
}
