/**
 * Chart of accounts (modules/accounting.md) — Tally-style groups and the ledgers the books post to.
 * A ledger is addressed by a key:
 *   contact:<id>[:c|:s]  customer / supplier (journal lines carry the side for a contact that is both)
 *   account:<id>         cash / bank / UPI payment account (account:none = money with no account picked)
 *   expense:<id>         expense category (expense:none = no category)
 *   staff:<userId>       staff member: salary due (Cr, payable) / advance given (Dr) — salary posts Dr expense, Cr staff
 *   ledger:<id>          ledger created on the chart (capital, drawings, loans, fixed assets, other income…)
 *   tax:out:<name> / tax:in:<name>   GST components collected / paid
 *   sys:<key>            built-in ledgers (sales, purchase, discounts, round off…)
 * Client-safe: no server imports.
 */
export type Nature = "asset" | "liability" | "equity" | "income" | "expense";
export type GroupDef = { key: string; name: string; parent: string | null; nature: Nature; /** trading account (gross profit) */ trading?: boolean };

export const GROUPS: GroupDef[] = [
  { key: "current_assets", name: "Current Assets", parent: null, nature: "asset" },
  { key: "cash", name: "Cash-in-hand", parent: "current_assets", nature: "asset" },
  { key: "bank", name: "Bank Accounts", parent: "current_assets", nature: "asset" },
  { key: "debtors", name: "Sundry Debtors", parent: "current_assets", nature: "asset" },
  { key: "stock", name: "Stock-in-hand", parent: "current_assets", nature: "asset" },
  { key: "supp_adv", name: "Advances to Suppliers", parent: "current_assets", nature: "asset" },
  { key: "staff_adv", name: "Staff Advances", parent: "current_assets", nature: "asset" },
  { key: "loans_adv", name: "Loans & Advances (Asset)", parent: "current_assets", nature: "asset" },
  { key: "deposits", name: "Deposits (Asset)", parent: "current_assets", nature: "asset" },
  { key: "fixed_assets", name: "Fixed Assets", parent: null, nature: "asset" },
  { key: "current_liab", name: "Current Liabilities", parent: null, nature: "liability" },
  { key: "creditors", name: "Sundry Creditors", parent: "current_liab", nature: "liability" },
  { key: "cust_adv", name: "Advances from Customers", parent: "current_liab", nature: "liability" },
  { key: "staff_payable", name: "Salary & Staff Payable", parent: "current_liab", nature: "liability" },
  { key: "duties", name: "Duties & Taxes", parent: "current_liab", nature: "liability" },
  { key: "provisions", name: "Provisions & Payables", parent: "current_liab", nature: "liability" },
  { key: "loans_liab", name: "Loans (Liability)", parent: null, nature: "liability" },
  { key: "suspense", name: "Suspense & Clearing", parent: null, nature: "liability" },
  { key: "capital", name: "Capital Account", parent: null, nature: "equity" },
  { key: "reserves", name: "Reserves & Surplus", parent: null, nature: "equity" },
  { key: "sales_acc", name: "Sales Accounts", parent: null, nature: "income", trading: true },
  { key: "direct_income", name: "Direct Incomes", parent: null, nature: "income", trading: true },
  { key: "indirect_income", name: "Indirect Incomes", parent: null, nature: "income" },
  { key: "purchase_acc", name: "Purchase Accounts", parent: null, nature: "expense", trading: true },
  { key: "direct_exp", name: "Direct Expenses", parent: null, nature: "expense", trading: true },
  { key: "indirect_exp", name: "Indirect Expenses", parent: null, nature: "expense" },
];
export const groupOf = (key: string) => GROUPS.find((g) => g.key === key);
/** Groups a ledger created on the chart may go under (party, cash/bank, tax and stock groups are filled automatically). */
export const CUSTOM_GROUPS = GROUPS.filter((g) => !["current_assets", "current_liab", "cash", "bank", "debtors", "creditors", "stock", "duties", "supp_adv", "cust_adv", "staff_adv", "staff_payable"].includes(g.key));

export const SYS: Record<string, { name: string; group: string }> = {
  sales: { name: "Sales", group: "sales_acc" },
  sales_return: { name: "Sales Return", group: "sales_acc" },
  purchase: { name: "Purchase", group: "purchase_acc" },
  purchase_return: { name: "Purchase Return", group: "purchase_acc" },
  charges_collected: { name: "Delivery & Other Charges Collected", group: "direct_income" },
  discount_allowed: { name: "Discount Allowed", group: "indirect_exp" },
  discount_received: { name: "Discount Received", group: "indirect_income" },
  round_off: { name: "Round Off", group: "indirect_exp" },
  // loyalty points used to pay (modules/loyalty.md §7a): a cost when they are used, never when they are earned
  loyalty_rewards: { name: "Loyalty Rewards", group: "indirect_exp" },
  // counted cash at register close minus what the drawer should hold (register.ts) — a shortage is a debit, an excess a credit
  cash_short_excess: { name: "Cash Short / Excess", group: "indirect_exp" },
  // posted by the app at each month's end (services/fixed-assets.ts); a journal may name it too
  depreciation: { name: "Depreciation", group: "indirect_exp" },
  expenses_payable: { name: "Expenses Payable", group: "provisions" },
  // refundable deposits taken (rental): the shop holds them for the customer until refunded or set against a bill
  deposits_held: { name: "Customer Deposits Held", group: "provisions" },
  contra: { name: "Transfers in Transit (Contra)", group: "suspense" },
  suspense: { name: "Suspense (unlinked money)", group: "suspense" },
  opening_diff: { name: "Opening Balance Difference", group: "capital" },
};

/** Ledgers every business starts with on the chart (created on first visit; editable / deletable while unused). */
export const DEFAULT_LEDGERS: Array<{ name: string; group: string }> = [
  { name: "Capital", group: "capital" },
  { name: "Drawings", group: "capital" },
  { name: "Loans Taken", group: "loans_liab" },
  { name: "Other Income", group: "indirect_income" },
  { name: "Furniture & Equipment", group: "fixed_assets" },
];

export const contactKey = (id: number, side?: "customer" | "supplier") => `contact:${id}${side ? (side === "customer" ? ":c" : ":s") : ""}`;
/** The ledger a key posts to: a contact's side suffix is only for its trade balance, the ledger is the contact's. */
export const ledgerOf = (key: string) => key.replace(/^(contact:\d+):[cs]$/, "$1");
export function parseKey(key: string): { kind: string; id: number | null; rest: string } {
  const [kind = "", a = "", ...more] = key.split(":");
  const n = Number(a);
  return { kind, id: Number.isInteger(n) && a !== "" ? n : null, rest: [a, ...more].join(":") };
}
export const isDebitNature = (n: Nature) => n === "asset" || n === "expense";
