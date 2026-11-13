/**
 * Staff commissions (modules/commissions.md) — the shapes of a rule. Pure: the schema, the service and the screens
 * read it.
 */
/** Which bill a rule earns on: `sale` = ordinary sales (POS / invoice), `repair` = repair job bills, `rental` = rental bills. */
export const COMMISSION_MODULES = ["sale", "repair", "rental"] as const;
export type CommissionModule = (typeof COMMISSION_MODULES)[number];
/**
 * What the % is taken of (all before tax): `order_total` / `bill_total` = the bill after discounts, minus returns;
 * `profit` = that minus the FIFO cost of the stock it issued; `labour` (repair) = the service lines only;
 * `order_paid` (sale) = the bill total, but earned only as the bill is paid (dated when the money comes in).
 */
export const COMMISSION_BASES = ["order_total", "bill_total", "profit", "labour", "order_paid"] as const;
export type CommissionBasis = (typeof COMMISSION_BASES)[number];
export const COMMISSION_BASES_FOR: Record<CommissionModule, readonly CommissionBasis[]> = {
  sale: ["order_total", "profit", "order_paid"],
  repair: ["labour", "bill_total", "profit"],
  rental: ["bill_total"],
};
/** The optional module a rule's bills come from (sales are core). */
export const COMMISSION_MODULE_GATE: Record<CommissionModule, string | null> = { sale: null, repair: "repair", rental: "rental" };
export const COMMISSION_MODULE_LABEL: Record<CommissionModule, string> = { sale: "Sales", repair: "Repairs", rental: "Rentals" };
export const COMMISSION_BASIS_LABEL: Record<CommissionBasis, string> = { order_total: "Bill total", bill_total: "Bill total", profit: "Profit", labour: "Labour only", order_paid: "Bill total, when paid" };
/** Who earns on a sale (business setting `settings.commissions.agentMode`, modules/commissions.md §Rules):
 * `logged_in_user` = whoever bills it; `selected_user` = any staff member picked on the bill (else the biller);
 * `dedicated_agents` = only users marked as commission agents can be picked (else the biller). */
export const AGENT_MODES = ["logged_in_user", "selected_user", "dedicated_agents"] as const;
export type AgentMode = (typeof AGENT_MODES)[number];
export const AGENT_MODE_LABEL: Record<AgentMode, string> = { logged_in_user: "The person who bills it", selected_user: "A staff member picked on the bill", dedicated_agents: "A sales agent picked on the bill (agents only)" };
export function agentModeOf(settings: Record<string, unknown> | null | undefined): AgentMode {
  const v = (settings?.commissions as { agentMode?: string } | undefined)?.agentMode;
  return (AGENT_MODES as readonly string[]).includes(v ?? "") ? (v as AgentMode) : "logged_in_user";
}
