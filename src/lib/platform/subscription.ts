import Decimal from "decimal.js";
import { allowedModules, effectiveModules, type ModuleOverrides } from "@/lib/modules/registry";

/**
 * A business's standing on its plan (docs/19 §6), worked out from the subscription's dates — nothing to keep in sync
 * by a cron. No subscription at all = "unmanaged" (businesses from before plans existed, and desktop setup A without a
 * licence yet): full access, no limits except the default number of locations (locationLimit).
 */
export type SubState = "unmanaged" | "trial" | "active" | "past_due" | "expired" | "suspended" | "cancelled";
export type SubInfo = {
  state: SubState;
  readOnly: boolean;
  planName: string | null;
  periodEnd: string | null;
  /** last day before read-only (period end + grace) */
  graceUntil: string | null;
  daysLeft: number | null;
  features: { modules?: string[]; maxUsers?: number | null; maxLocations?: number | null };
  /** the desktop app's standing comes from its licence (lib/desktop/licence-state.ts) */
  source?: "licence";
  licenceStatus?: string;
};

const DAY = 86400_000;

/** Every company may have this many locations (its first shop included) unless its plan or Super admin allows more (docs/19 §14). */
export const DEFAULT_LOCATIONS = 2;

/** Locations a plan gives: its own number, never fewer than the default everyone gets. */
export const planLocations = (features: { maxLocations?: number | null } | null | undefined) => Math.max(features?.maxLocations ?? DEFAULT_LOCATIONS, DEFAULT_LOCATIONS);

/** Locations a company may have, from its worked-out features (session.sub); no plan at all = the default. */
export const locationLimit = (sub: { features: SubInfo["features"] } | null | undefined) => sub?.features.maxLocations ?? DEFAULT_LOCATIONS;

/** The plan's features with the company's own module and location changes applied (Super admin › business › Plan, docs/19 §13–14). */
export function companyFeatures(features: SubInfo["features"], overrides?: ModuleOverrides | null): SubInfo["features"] {
  const modules = allowedModules(features.modules ?? null, overrides);
  const { modules: _, ...plan } = features;
  const rest = { ...plan, maxLocations: overrides?.maxLocations ?? planLocations(features) };
  return modules ? { ...rest, modules } : rest;
}

export function subscriptionState(
  sub: { status: string; periodEnd: string | Date | null; moduleOverrides?: ModuleOverrides | null } | null,
  plan: { name: string; graceDays: number; features: SubInfo["features"] } | null,
  now = new Date(),
): SubInfo {
  if (!sub || !plan) return { state: "unmanaged", readOnly: false, planName: null, periodEnd: null, graceUntil: null, daysLeft: null, features: {} };
  const end = sub.periodEnd ? new Date(sub.periodEnd) : null;
  const grace = end ? new Date(end.getTime() + plan.graceDays * DAY) : null;
  const base = { planName: plan.name, periodEnd: end?.toISOString() ?? null, graceUntil: grace?.toISOString() ?? null, features: companyFeatures(plan.features ?? {}, sub.moduleOverrides) };
  if (sub.status === "suspended" || sub.status === "cancelled") return { ...base, state: sub.status, readOnly: true, daysLeft: 0 };
  if (!end || now <= end) return { ...base, state: sub.status === "trial" ? "trial" : "active", readOnly: false, daysLeft: end ? Math.ceil((end.getTime() - now.getTime()) / DAY) : null };
  if (grace && now <= grace) return { ...base, state: "past_due", readOnly: false, daysLeft: Math.ceil((grace.getTime() - now.getTime()) / DAY) };
  return { ...base, state: "expired", readOnly: true, daysLeft: 0 };
}

/**
 * Read-only: only permissions that look, print or export stay — every write needs a create / update / delete / … key
 * (CLAUDE.md: every action references a registered key), so one filter closes all of them and their buttons.
 */
const READ_KEYS = /(^|\.)(view|view_all|view_own|view_ledger|view_attachments|view_profit_on_sale|journal\.view|print|download_pdf|export|export_statement|share|share_statement|reports|access)$/;
// the POS and the cutting stations exist to enter data — they close too; seeing every shop's records stays
const CLOSED = new Set(["pos.access", "kitchen.kds.access"]);
// ai.connect stays: a connected assistant goes view-only like the browser (docs/26 §3) instead of being refused with
// "your role may no longer connect"; every write it could make is closed by its own key
export const keepWhenReadOnly = (key: string) => !CLOSED.has(key) && (key.startsWith("dashboard.") || key === "location.access_all" || key === "ai.connect" || key.startsWith("report.") || READ_KEYS.test(key));

/**
 * Optional modules a plan doesn't include are switched off whatever the business's own toggles say, and a module whose
 * required modules are off is off too (lib/modules/registry.ts effectiveModules — the plan is a ceiling, docs/19 §13).
 */
export function planModules(enabled: Record<string, boolean>, features: SubInfo["features"]): Record<string, boolean> {
  return effectiveModules(enabled, features.modules ?? null);
}

/** Shops a company's price covers when a price per shop is set and nothing else was agreed: the first one. */
export const DEFAULT_LOCATIONS_INCLUDED = 1;

/**
 * What this company pays each period: its own price and period when the super admin set them (Super admin › business ›
 * Plan), otherwise the plan's — plus its price per shop for every shop it may have beyond those the price covers
 * (docs/19 §14). It goes by the shops *allowed*, like PCs: that number is known here whatever database the company's
 * data is in, and changes only when the super admin changes it. A one-time plan stays one-time; only its price can change.
 */
export function companyPrice(
  plan: { price: string | number; period: string; features?: SubInfo["features"] | null },
  sub: { customPrice?: string | number | null; customPeriod?: string | null; moduleOverrides?: ModuleOverrides | null } | null | undefined,
): { price: string; period: string; custom: boolean; shops?: { base: string; each: string; charged: number } } {
  const base = sub?.customPrice != null ? String(sub.customPrice) : String(plan.price);
  const period = plan.period === "none" ? "none" : sub?.customPeriod || plan.period;
  const custom = sub?.customPrice != null || (plan.period !== "none" && !!sub?.customPeriod && sub.customPeriod !== plan.period);
  const o = sub?.moduleOverrides;
  if (o?.locationPrice == null) return { price: base, period, custom };
  const charged = Math.max(0, (o.maxLocations ?? planLocations(plan.features)) - (o.locationsIncluded ?? DEFAULT_LOCATIONS_INCLUDED));
  return { price: new Decimal(base).add(new Decimal(o.locationPrice).mul(charged)).toFixed(4), period, custom: true, shops: { base, each: o.locationPrice, charged } };
}

/** "add 1 month" etc. for a payment: from the later of now and the current end, so paying early never loses days. */
export function extendPeriod(currentEnd: Date | null, period: string, periods: number, now = new Date()): Date | null {
  if (period === "none") return null;
  const from = currentEnd && currentEnd > now ? new Date(currentEnd) : new Date(now);
  const months = { monthly: 1, quarterly: 3, yearly: 12 }[period] ?? 1;
  // same day N months on, clamped to the target month's last day: 31 Jan + 1 month = 28/29 Feb, not 3 Mar
  const target = from.getUTCMonth() + months * periods;
  const lastDay = new Date(Date.UTC(from.getUTCFullYear(), target + 1, 0)).getUTCDate();
  return new Date(Date.UTC(from.getUTCFullYear(), target, Math.min(from.getUTCDate(), lastDay), from.getUTCHours(), from.getUTCMinutes(), from.getUTCSeconds()));
}
