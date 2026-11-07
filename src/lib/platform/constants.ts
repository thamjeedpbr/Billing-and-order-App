/** Optional modules a plan can include, and the desktop setups (docs/18 §0) — shared by the super admin forms and services. */
export const OPTIONAL_MODULES = ["kitchen", "printer", "delivery", "manufacturing", "lanes", "commissions"] as const;
export const SETUPS = ["cloud", "offline_hub", "hub_sync", "per_pc", "direct"] as const;
export const SETUP_LABELS: Record<(typeof SETUPS)[number], string> = { cloud: "Cloud (website)", offline_hub: "A · Offline hub", hub_sync: "B · Hub + cloud sync", per_pc: "C · Every PC + sync", direct: "D · Direct to own database" };
export const PRICING_LABELS = { per_business: "Per business (subscription)", per_device: "Per PC (subscription)", one_time: "One-time per PC" } as const;
export const PERIOD_LABELS = { monthly: "month", quarterly: "quarter", yearly: "year", none: "one-time" } as const;
