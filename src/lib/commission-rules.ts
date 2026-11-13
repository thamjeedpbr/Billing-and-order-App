/**
 * Staff commissions (modules/commissions.md) — the shapes of a rule. Pure: the schema, the service and the screens
 * read it.
 */
/** Which bill a rule earns on: `sale` = ordinary sales (POS / invoice), `repair` = repair job bills, `rental` = rental bills. */
export const COMMISSION_MODULES = ["sale", "repair", "rental"] as const;
export type CommissionModule = (typeof COMMISSION_MODULES)[number];
/**
 * What the % is taken of (all before tax): `order_total` / `bill_total` = the bill after discounts, minus returns;
 * `profit` = that minus the FIFO cost of the stock it issued; `labour` (repair) = the service lines only.
 */
export const COMMISSION_BASES = ["order_total", "bill_total", "profit", "labour"] as const;
export type CommissionBasis = (typeof COMMISSION_BASES)[number];
export const COMMISSION_BASES_FOR: Record<CommissionModule, readonly CommissionBasis[]> = {
  sale: ["order_total", "profit"],
  repair: ["labour", "bill_total", "profit"],
  rental: ["bill_total"],
};
/** The optional module a rule's bills come from (sales are core). */
export const COMMISSION_MODULE_GATE: Record<CommissionModule, string | null> = { sale: null, repair: "repair", rental: "rental" };
export const COMMISSION_MODULE_LABEL: Record<CommissionModule, string> = { sale: "Sales", repair: "Repairs", rental: "Rentals" };
export const COMMISSION_BASIS_LABEL: Record<CommissionBasis, string> = { order_total: "Bill total", bill_total: "Bill total", profit: "Profit", labour: "Labour only" };
