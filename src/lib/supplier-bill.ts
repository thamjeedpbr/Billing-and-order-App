/** Purchase settings: `settings.purchases.supplier_bill` — is the supplier's bill no. mandatory / unique per supplier per FY. */
export type SupplierBillRule = { required: boolean; unique: boolean };

export function supplierBillRule(settings: unknown): SupplierBillRule {
  const sb = ((settings as Record<string, unknown> | null)?.purchases as Record<string, unknown> | undefined)?.supplier_bill as Record<string, unknown> | undefined;
  return { required: sb?.required === true, unique: sb?.unique !== false };
}

/** Financial year containing `date` (local calendar date): inclusive `from`, exclusive `to`, both `YYYY-MM-DD`. */
export function fyRange(date: string | Date, fyStartMonth: number) {
  const d = typeof date === "string" ? date.slice(0, 10) : date.toISOString().slice(0, 10);
  const [y, m] = d.split("-").map(Number) as [number, number];
  const start = m >= fyStartMonth ? y : y - 1;
  const mm = String(fyStartMonth).padStart(2, "0");
  return { from: `${start}-${mm}-01`, to: `${start + 1}-${mm}-01`, label: `${start}-${String((start + 1) % 100).padStart(2, "0")}` };
}

/** Normalised bill no. used for the duplicate check (trim + case-insensitive). */
export const normBillNo = (v: string | null | undefined) => (v ?? "").trim().toLowerCase();
