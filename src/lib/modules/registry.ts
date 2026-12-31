/**
 * Optional modules — the one list (docs/25 §3.3). Settings › Business, Super admin › Plans, the plan check and the
 * permission gate all read it. A module's permission keys start with its key (`lanes.*`), so `can()` switches them off
 * with the module.
 *
 * Adding a module (docs/14 lesson 4): an entry here → permission keys in auth/permissions.ts → `pnpm db:seed` →
 * default roles → its number series / seed data → menus, reports, widgets → docs.
 */
export type ModuleDef = {
  key: string;
  label: string;
  /** one line for Settings › Business and the plan form */
  desc: string;
  /** other optional modules that must be on for this one to work */
  requires?: readonly string[];
  /** Only Super admin switches it on (Business › WhatsApp): the business sees it greyed in Settings › Modules. */
  adminOnly?: boolean;
};

export const MODULE_REGISTRY = [
  { key: "kitchen", label: "Kitchen / cutting stations", desc: "Orders go to stations, KDS, weight confirmation" },
  { key: "printer", label: "Printers & devices", desc: "Print agent, KOT printers, scales, displays" },
  // docs/35 — label scales in the fresh sections: which items go on them, their codes, export file, direct send
  { key: "scales", label: "Weighing scales (label scales)", desc: "Fresh items on the label scales: scale codes, export file, send prices to the scales over the network" },
  { key: "delivery", label: "Delivery", desc: "Delivery orders, zones, riders, COD" },
  { key: "manufacturing", label: "Manufacturing", desc: "Recipes / BOM, production orders" },
  // modules/production-planning.md — plans what to make, works out raw materials, buys and makes the shortages
  { key: "mfg_planning", label: "Production planning", desc: "Plan what to make, work out raw materials, buy and make the shortages", requires: ["manufacturing"] },
  { key: "lanes", label: "Lanes (van sales)", desc: "Routes, trips, field collection" },
  // split off lanes: its permission keys stay `lanes.reports.*` (PERMISSION_SUBMODULES below maps them here)
  { key: "lane_reports", label: "Lane reports", desc: "Sales, collections and stops per lane and rep", requires: ["lanes"] },
  { key: "commissions", label: "Staff commissions", desc: "Rules, ledger, payouts" },
  // docs/25 — shop-type modules
  { key: "repair", label: "Repair", desc: "Repair jobs, technicians, parts and a tracking link" },
  { key: "used_devices", label: "Used devices", desc: "Buy, refurbish and resell second-hand phones, laptops and more by IMEI or serial" },
  { key: "rental", label: "Rental", desc: "Rent items by the hour, day or month with deposits" },
  // docs/30 — customer feedback on repairs, rentals, used devices and bills; video evidence on repairs, used devices, rentals
  { key: "feedback", label: "Customer feedback", desc: "Customers rate repairs, rentals, used devices and bills; staff call back low ratings" },
  { key: "video_evidence", label: "Video evidence", desc: "Record the device on video at drop-off, buy or hand-over and keep it on YouTube" },
  // docs/26 — AI connector: Claude, ChatGPT and other assistants work inside the app as one signed-in user (MCP)
  { key: "ai", label: "AI assistants", desc: "Connect Claude, ChatGPT and other AI apps to work as a signed-in user" },
  // docs/27 — Online store: categories, products, offers and banners for a shop front (website / app) built on the Store API
  { key: "ecommerce", label: "Online store", desc: "Sell online through your own website or app, using the Store API" },
  // docs/31 Part B — WhatsApp: a number connected by Super admin, the inbox, automatic messages, bot, orders from chat
  // docs/32 — Staff & payroll: HR profile, papers with expiry (iqama, passport, visa…), reminders; pay and payroll later (H2)
  { key: "hrm", label: "Staff & HR", desc: "Staff profiles, photos and papers with expiry dates, reminders and alerts" },
  // modules/investments.md — investors' money in the wallet, locked for investments; deals and profit shares later
  // modules/loyalty.md — customers earn points on bills (base rate + category rules), spend them, move them to the wallet
  { key: "loyalty", label: "Loyalty points", desc: "Customers earn points on what they buy and spend them on bills or move them to their wallet" },
  { key: "investments", label: "Investments", desc: "Investors put money in, it funds purchases, they get a share of the profit" },
  // docs/41 — public menu opened by a table's code; own module, a restaurant need not have the online store
  { key: "qr_menu", label: "QR menu", desc: "Guests scan a code on their table and see your menu on their phone" },
  { key: "whatsapp", label: "WhatsApp", desc: "Chats, automatic bill and receipt messages, bot, orders from chat", adminOnly: true },
] as const satisfies readonly ModuleDef[];

export type ModuleKey = (typeof MODULE_REGISTRY)[number]["key"];
export const OPTIONAL_MODULES = MODULE_REGISTRY.map((m) => m.key) as [ModuleKey, ...ModuleKey[]];
export const MODULE_LABELS = Object.fromEntries(MODULE_REGISTRY.map((m) => [m.key, m.label])) as Record<ModuleKey, string>;

/**
 * Permission keys that belong to a module other than the one their first segment names: a part split off into a module
 * of its own keeps its keys (roles keep working) and is switched by its own module.
 */
const PERMISSION_SUBMODULES: ReadonlyArray<readonly [prefix: string, module: ModuleKey]> = [["lanes.reports.", "lane_reports"]];

/** The module that switches a permission key on and off (`lanes.view` → lanes, `lanes.reports.own` → lane_reports). */
export function moduleOfPermission(key: string): string {
  for (const [prefix, m] of PERMISSION_SUBMODULES) if (key.startsWith(prefix)) return m;
  return key.split(".")[0]!;
}

/**
 * docs/19 §13: a company's own changes to its plan's modules (Super admin › business › Plan). `add` lets in a module the
 * plan doesn't include, `remove` keeps out one it does. Stored as the difference, so a later change to the plan still
 * reaches the company.
 */
/** A company's own changes to its plan: modules added / removed, (docs/18 §0) setups added / removed, and its shops (docs/19 §14): how many, what each one costs, and how many the company's price already covers. */
export type ModuleOverrides = { add?: string[]; remove?: string[]; setupsAdd?: string[]; setupsRemove?: string[]; maxLocations?: number; locationPrice?: string; locationsIncluded?: number };

/** The modules a company may use: its plan's list (none = every module), plus its additions, minus its removals. */
export function allowedModules(planModules: readonly string[] | null | undefined, overrides?: ModuleOverrides | null): string[] | null {
  const add = overrides?.add ?? [], remove = new Set(overrides?.remove ?? []);
  if (!planModules && !remove.size) return null;
  const base = planModules ?? OPTIONAL_MODULES;
  return [...new Set([...base, ...add])].filter((m) => !remove.has(m));
}

/** Modules only Super admin switches (docs/31 §B1). */
export const ADMIN_ONLY_MODULES: ReadonlySet<string> = new Set((MODULE_REGISTRY as readonly ModuleDef[]).filter((m) => m.adminOnly).map((m) => m.key));

export function isModuleKey(k: string): k is ModuleKey {
  return (OPTIONAL_MODULES as readonly string[]).includes(k);
}

/** The modules a module needs, itself included, deepest first. */
export function withRequired(key: string, seen = new Set<string>()): string[] {
  if (seen.has(key)) return [];
  seen.add(key);
  const def = (MODULE_REGISTRY as readonly ModuleDef[]).find((m) => m.key === key);
  return [...(def?.requires ?? []).flatMap((r) => withRequired(r, seen)), key];
}

/**
 * A business's own switches, made consistent: a module that is on switches on what it requires, and unknown keys are
 * dropped. Kept as a full map (every registry key true/false), the shape `businesses.enabled_modules` stores.
 */
export function normaliseEnabled(enabled: Record<string, boolean | undefined>): Record<ModuleKey, boolean> {
  const on = new Set<string>();
  for (const m of OPTIONAL_MODULES) if (enabled[m]) for (const r of withRequired(m)) on.add(r);
  return Object.fromEntries(OPTIONAL_MODULES.map((m) => [m, on.has(m)])) as Record<ModuleKey, boolean>;
}

/**
 * docs/19 §13: the plan is a ceiling. A module counts only when the plan allows it (no list = every module), the
 * business switched it on, and everything it requires is on too. Never rewrites the business's own switches.
 */
export function effectiveModules(enabled: Record<string, boolean | undefined>, planModules?: readonly string[] | null): Record<string, boolean> {
  const allowed = (m: string) => !planModules || planModules.includes(m);
  const on = (m: string): boolean => Boolean(enabled[m]) && allowed(m) && withRequired(m).every((r) => r === m || on(r));
  // keep keys that are not (yet) in the registry untouched apart from the plan ceiling, as before
  return Object.fromEntries(Object.entries(enabled).map(([k, v]) => [k, isModuleKey(k) ? on(k) : Boolean(v) && allowed(k)]));
}
