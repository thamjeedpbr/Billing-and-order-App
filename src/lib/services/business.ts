"use server";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { SALE_COLUMNS } from "@/lib/sale-settings";
import { getControlDb, getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { ADMIN_ONLY_MODULES, OPTIONAL_MODULES, normaliseEnabled } from "@/lib/modules/registry";
import { SHOP_TYPE_KEYS } from "@/lib/modules/shop-types";
import type { ActionResult } from "@/lib/validation/common";
import { offlineHostsSchema } from "@/lib/offline-hosts";
import { countryById } from "@/lib/countries";
import { allowedTaxSystems, defaultTaxLabel, taxSystemOf } from "@/lib/tax-system";

/** Default discount type: fixed amount, percentage, or none ("" = no type picked). */
const DISC = z.enum(["", "fixed", "percentage"]);
const schema = z.object({
  name: z.string().trim().min(1, "Required"),
  // docs/03 §2a: the business's country (phone rules); the form pre-fills currency + time zone from it
  countryId: z.coerce.number().int().positive().refine((v) => !!countryById(v), "Pick a country"),
  currencyCode: z.string().trim().length(3).toUpperCase(),
  currencySymbol: z.string().trim().min(1),
  currencyPlacement: z.enum(["before", "after"]),
  currencyPrecision: z.coerce.number().int().min(0).max(4),
  quantityPrecision: z.coerce.number().int().min(0).max(4),
  timeZone: z.string().trim().min(1).refine((tz) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } }, "Not a time zone — e.g. Asia/Kolkata, Asia/Dubai"),
  dateFormat: z.string().min(1),
  fyStartMonth: z.coerce.number().int().min(1).max(12),
  taxLabel1: z.string().trim().nullable(), taxNumber1: z.string().trim().nullable(),
  // lib/tax-system.ts: India GST, VAT (the country's preset) or no tax
  taxSystem: z.enum(["gst", "vat", "none"]),
  sellPriceTax: z.enum(["inclusive", "exclusive"]),
  defaultProfitPercent: z.preprocess((v) => (v === "" ? 0 : v), z.coerce.number().min(0)),
  costingMethod: z.enum(["fifo", "avco"]),
  skuPrefix: z.string().trim().nullable(),
  enableProductExpiry: z.preprocess((v) => v === "on" || v === true, z.boolean()),
  transactionEditDays: z.coerce.number().int().min(0),
  pos: z.object({ allow_overselling: z.boolean(), require_serial: z.boolean().default(false), round_to_whole: z.boolean(), print_preview: z.boolean().default(false), ui_mode: z.enum(["classic", "simple"]), language: z.enum(["en", "ml", "hi"]) }),
  manufacturing: z.object({ allow_negative: z.boolean(),
    // lib/make-when-sold.ts; left out (the module is off) = as it was
    make_when_sold: z.boolean().optional(),
    // modules/production-planning.md §Settings
    planning: z.object({ forecastDays: z.coerce.number().int().min(1).max(365), coverDays: z.coerce.number().int().min(1).max(120), roundToOrderQty: z.boolean(), countOnOrder: z.boolean(), wholeBatches: z.boolean(), makeSemiFinished: z.boolean() }).optional() }),
  payments: z.object({ opening_first: z.boolean() }),
  // lib/print/preview-pref.ts: print pages show the document and print on a tap (each device can change it on the page)
  print: z.object({ preview: z.boolean() }),
  purchases: z.object({ supplier_bill: z.object({ required: z.boolean(), unique: z.boolean() }) }),
  sales: z.object({
    columns: z.object({ unit_price: z.boolean(), tax_mode: z.boolean(), discount: z.boolean(), tax: z.boolean() }),
    discount_defaults: z.object({ line: DISC, bill: DISC, pos_bill: DISC }),
  }),
});

export const saveBusiness = action({
  schema, permission: "settings.business",
  run: async (input, session) => {
    const db = await getDb();
    const { pos, manufacturing, payments, print, purchases, sales, taxSystem, ...rest } = input;
    const cur = (session.business!.settings as Record<string, unknown>) ?? {};
    const settings = { ...cur, pos: { ...((cur.pos as Record<string, unknown>) ?? {}), ...pos }, manufacturing: { ...((cur.manufacturing as Record<string, unknown>) ?? {}), ...manufacturing }, payments: { ...((cur.payments as Record<string, unknown>) ?? {}), ...payments }, print: { ...((cur.print as Record<string, unknown>) ?? {}), ...print }, purchases: { ...((cur.purchases as Record<string, unknown>) ?? {}), ...purchases }, sales: { ...((cur.sales as Record<string, unknown>) ?? {}), ...sales }, tax: { ...((cur.tax as Record<string, unknown>) ?? {}), system: taxSystem } };
    // docs/39 §12.6 (V2): a PC whose company is registered in Super admin keeps Quikpair's name, country and tax number
    if (typeof cur.registeredV === "number") {
      const b = session.business!;
      if (rest.name !== b.name || rest.countryId !== b.countryId || (rest.taxNumber1 || null) !== (b.taxNumber1 || null))
        throw new AppError("The business name, country and tax number are set by Quikpair — ask us to change them. Company › Sync company details brings the change here.", "name");
    }
    const wasSystem = taxSystemOf(session.business);
    const country = countryById(rest.countryId)!;
    if (!allowedTaxSystems(country).includes(taxSystem)) throw new AppError(country.code === "IN" ? "A business in India uses GST (or No tax) — VAT is for other countries." : "GST is India's tax — pick VAT or No tax for this country.", "taxSystem");
    // a new tax system (or a new country under VAT) brings its starting rates; a label still on the old default follows it
    const oldLabel = defaultTaxLabel(countryById(session.business!.countryId) ?? country, wasSystem);
    if (!rest.taxLabel1 || (rest.taxLabel1 === oldLabel && (taxSystem !== wasSystem || rest.countryId !== session.business!.countryId))) rest.taxLabel1 = defaultTaxLabel(country, taxSystem);
    await db.update(s.businesses).set({ ...rest, defaultProfitPercent: String(rest.defaultProfitPercent), settings, updatedAt: new Date() }).where(eq(s.businesses.id, session.business!.id));
    if (taxSystem !== wasSystem || (taxSystem === "vat" && rest.countryId !== session.business!.countryId)) await (await import("./seed-defaults")).seedTaxPreset(db, session.business!.id, taxSystem);
    // a business with its own database: the control database's record keeps its name (sign-in page, admin)
    if (await (await import("@/lib/db/tenant")).currentTenant()) {
      await (await getControlDb()).update(s.businesses).set({ name: rest.name, countryId: rest.countryId, updatedAt: new Date() }).where(eq(s.businesses.id, session.business!.id));
    }
    revalidatePath("/", "layout");
    return { ok: true };
  },
});

export async function saveBusinessForm(_prev: ActionResult<{ ok: boolean }> | null, fd: FormData) {
  const o = Object.fromEntries(fd.entries()) as Record<string, unknown>;
  o.taxSystem = fd.get("taxSystem") || "gst";
  o.pos = { allow_overselling: fd.get("pos_allow_overselling") === "on", require_serial: fd.get("pos_require_serial") === "on", round_to_whole: fd.get("pos_round_to_whole") === "on", print_preview: fd.get("pos_print_preview") === "on", ui_mode: fd.get("pos_ui_mode") === "simple" ? "simple" : "classic", language: (["ml", "hi"].includes(String(fd.get("pos_language"))) ? String(fd.get("pos_language")) : "en") as "en" | "ml" | "hi" };
  o.manufacturing = { allow_negative: fd.get("mfg_allow_negative") === "on",
    ...(fd.has("mfg_make_shown") ? { make_when_sold: fd.get("mfg_make_when_sold") === "on" } : {}),
    ...(fd.has("plan_forecast_days") ? { planning: { forecastDays: fd.get("plan_forecast_days") || 28, coverDays: fd.get("plan_cover_days") || 7, roundToOrderQty: fd.get("plan_round") === "on",
      countOnOrder: fd.get("plan_on_order") === "on", wholeBatches: fd.get("plan_whole") === "on", makeSemiFinished: fd.get("plan_semi") === "on" } } : {}) };
  o.payments = { opening_first: fd.get("pay_opening_first") === "on" };
  o.print = { preview: fd.get("print_preview") === "on" };
  o.purchases = { supplier_bill: { required: fd.get("pur_bill_required") === "on", unique: fd.get("pur_bill_unique") === "on" } };
  o.sales = {
    columns: Object.fromEntries(SALE_COLUMNS.map((c) => [c.key, fd.get(`salecol_${c.key}`) === "on"])),
    discount_defaults: { line: fd.get("disc_line") ?? "fixed", bill: fd.get("disc_bill") ?? "fixed", pos_bill: fd.get("disc_pos_bill") ?? "fixed" },
  };
  return saveBusiness(o);
}

/**
 * Settings › Modules: the optional modules switched on, and the kind of shop. The plan decides which can be switched on
 * (docs/19 §2); a module outside the plan keeps the business's own stored switch (greyed on the form), so a later
 * upgrade brings it back as it was.
 */
export const saveModules = action({
  schema: z.object({ enabledModules: z.record(z.string(), z.boolean()), shopType: z.enum(SHOP_TYPE_KEYS).optional() }),
  permission: "settings.modules",
  run: async ({ enabledModules: asked, shopType }, session) => {
    const db = await getDb();
    const allowed = session.sub?.features.modules;
    const [stored] = await db.select({ m: s.businesses.enabledModules, t: s.businesses.shopType }).from(s.businesses).where(eq(s.businesses.id, session.business!.id));
    const raw = (stored?.m ?? {}) as Record<string, boolean>;
    // docs/31 §B1: a module only Super admin switches keeps its stored value, whatever the form sends
    const fixed = (k: string) => ADMIN_ONLY_MODULES.has(k) || Boolean(allowed && !allowed.includes(k));
    const notInPlan = allowed ? Object.entries(asked).filter(([k, on]) => on && !ADMIN_ONLY_MODULES.has(k) && !allowed.includes(k) && !raw[k]).map(([k]) => k) : [];
    if (notInPlan.length) throw new AppError(`Your plan doesn't include: ${notInPlan.join(", ")}. Ask us to upgrade the plan.`);
    const enabledModules = normaliseEnabled(Object.fromEntries(OPTIONAL_MODULES.map((k) => [k, fixed(k) ? Boolean(raw[k]) : Boolean(asked[k])])));
    await db.update(s.businesses).set({ enabledModules, updatedAt: new Date() }).where(eq(s.businesses.id, session.business!.id));
    // a new kind of shop: switch its modules on (never off) and add its starter categories
    if (shopType && shopType !== stored?.t) await (await import("./provision")).applyShopType(db, session.business!.id, shopType, { keep: enabledModules });
    revalidatePath("/", "layout");
    return { ok: true };
  },
});

export async function saveModulesForm(_prev: ActionResult<{ ok: boolean }> | null, fd: FormData) {
  return saveModules({ enabledModules: Object.fromEntries(OPTIONAL_MODULES.map((m) => [m, fd.get(`module_${m}`) === "on"])), ...(fd.get("shopType") ? { shopType: fd.get("shopType") } : {}) });
}

/**
 * Settings › Business › Shop PC for offline (docs/18 §7d): the hub address(es) the desktop app on each counter falls
 * back to while the website can't be reached. Only the company's own list — the counters pick it up the next time
 * they are online.
 */
export const saveOfflineHosts = action({
  schema: offlineHostsSchema, permission: "settings.business",
  run: async (input, session) => {
    const seen = new Set<string>();
    for (const [i, h] of input.hosts.entries()) {
      const key = `${h.address}:${h.port}`;
      if (seen.has(key)) throw new AppError("This address is in the list twice", `hosts.${i}.address`);
      seen.add(key);
    }
    if (input.enabled && !input.hosts.length) throw new AppError("Add the shop PC's address first, or switch this off");
    const db = await getDb();
    const cur = (session.business!.settings as Record<string, unknown>) ?? {};
    await db.update(s.businesses).set({ settings: { ...cur, offline_hosts: input }, updatedAt: new Date() }).where(eq(s.businesses.id, session.business!.id));
    revalidatePath("/", "layout");
    return { ok: true };
  },
});
