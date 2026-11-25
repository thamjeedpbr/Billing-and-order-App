/**
 * Settings › UAE VAT & e-invoicing (UAE only; docs/modules/tax-and-invoice-templates.md §UAE). Stored in
 * businesses.settings.uae. Pure — safe in client components.
 */
export type UaeSettings = {
  /** Revenue band of Ministerial Decision 244/2025: decides when e-invoicing becomes mandatory. */
  revenue: "50m+" | "below" | "government";
  /** The business is in a designated / free zone (PINT AE flag 1). */
  freeZone: boolean;
  /** The Accredited Service Provider chosen to send PINT AE e-invoices (name only — the files are handed over). */
  aspName: string;
  /** Margin scheme (used goods) — PINT AE flag 3 on every bill. */
  marginScheme: boolean;
};
export function uaeSettings(settings: unknown): UaeSettings {
  const u = ((settings as Record<string, unknown> | null)?.uae ?? {}) as Record<string, unknown>;
  return {
    revenue: u.revenue === "50m+" || u.revenue === "government" ? u.revenue : "below",
    freeZone: u.freeZone === true, marginScheme: u.marginScheme === true,
    aspName: typeof u.aspName === "string" ? u.aspName : "",
  };
}
/** The Decision 244/2025 dates for a revenue band: appoint an ASP by, e-invoicing mandatory from. */
export function uaeEinvoicingDates(revenue: UaeSettings["revenue"]) {
  if (revenue === "50m+") return { aspBy: "2026-10-30", liveFrom: "2027-01-01" };
  if (revenue === "government") return { aspBy: "2027-03-31", liveFrom: "2027-10-01" };
  return { aspBy: "2027-03-31", liveFrom: "2027-07-01" };
}
