/** Optional modules a plan can include, and the desktop setups (docs/18 §0) — shared by the super admin forms and services. */
export { OPTIONAL_MODULES } from "@/lib/modules/registry";
export const SETUPS = ["cloud", "offline_hub", "hub_sync", "per_pc", "direct"] as const;
export const SETUP_LABELS: Record<(typeof SETUPS)[number], string> = { cloud: "Cloud (website)", offline_hub: "A · Offline hub", hub_sync: "B · Hub + cloud sync", per_pc: "C · Every PC + sync", direct: "D · Direct to own database" };
/** The setups a company may use: its plan's, plus what the super admin added for it, minus what was taken away. */
export function allowedSetups(planSetups: readonly string[], overrides?: { setupsAdd?: string[]; setupsRemove?: string[] } | null): string[] {
  const remove = new Set(overrides?.setupsRemove ?? []);
  return SETUPS.filter((k) => (planSetups.includes(k) || (overrides?.setupsAdd ?? []).includes(k)) && !remove.has(k));
}
/** What Settings › Business › Setup shows (businesses.settings.setup); setup D isn't one a company runs day to day. */
export const CURRENT_SETUPS = ["cloud", "offline_hub", "hub_sync", "per_pc"] as const;
export const PRICING_LABELS = { per_business: "Per business (subscription)", per_device: "Per PC (subscription)", one_time: "One-time per PC" } as const;
export const PERIOD_LABELS = { monthly: "month", quarterly: "quarter", yearly: "year", none: "one-time" } as const;
