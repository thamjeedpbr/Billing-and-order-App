import "server-only";
import { can, type Session } from "@/lib/auth/session";

/**
 * docs/26 — fields a screen hides from a role (cost, profit, the seller of a used phone) must not reach an assistant
 * either. Read services return whole rows and leave that to the page, so the connector drops them by key here.
 */
type Rule = { perm: string; keys: RegExp };
const RULES: Record<string, Rule[]> = {
  product: [{ perm: "product.view_purchase_price", keys: /purchase|cost|margin|profit|landed/i }],
  stock: [{ perm: "product.view_purchase_price", keys: /cost|purchase|landed/i }, { perm: "product.view_stock_value", keys: /value/i }],
  sale: [{ perm: "sale.view_profit_on_sale", keys: /cost|profit|margin/i }],
  used_device: [
    // not the buyer (buyer_id, buyer_name …) nor the link to the purchase bill (purchase_id, purchase_status)
    { perm: "used_devices.view_buy_price", keys: /buy(?!er)|cost|purchase(?!_?(id|status)$)|profit|margin|refurb/i },
    { perm: "used_devices.view_seller", keys: /seller|id_proof|idProof|kyc/i },
  ],
  // a used phone's purchase bill carries who sold it (meta.usedDevice) and that person as its supplier
  used_buy_purchase: [{ perm: "used_devices.view_seller", keys: /seller|id_proof|idProof|kyc|^supplier$|^contact$/i }],
};

function strip(v: unknown, keys: RegExp, depth = 0): unknown {
  if (depth > 8 || v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map((x) => strip(x, keys, depth + 1));
  // only plain records are walked: a Date (every timestamp a row has), Decimal, Map … is kept as it is
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) if (!keys.test(k)) out[k] = strip(x, keys, depth + 1);
  return out;
}

export function redactFor<T>(session: Session, kind: keyof typeof RULES, value: T): T {
  let v: unknown = value;
  for (const r of RULES[kind] ?? []) if (!can(session, r.perm)) v = strip(v, r.keys);
  return v as T;
}

/**
 * What no assistant needs, whatever the role: lock codes, tokens (a contact's or rental's share-link token opens a
 * public page), hashes, and the number on a person's ID proof (Aadhaar, PAN, passport — docs/26 "never offered").
 * Applied to every fetched record and every list / ledger a read tool returns.
 */
const ALWAYS = /lock_?secret|lock_?code|pattern_?lock|token(?!_?no$)|hash|password|pin$|id_?(proof_?)?number/i; // tokenNo = the kitchen token printed on an order, not a secret
export const dropSecrets = <T>(value: T): T => strip(value, ALWAYS) as T;

/**
 * Report columns that carry cost or profit, for roles the lists and fetch hide them from. Reports whose own permission
 * is the grant to see those figures (profit & loss, stock value, purchases) and the repair reports (which hide part
 * cost themselves) keep every column. Keys and KPI labels are matched; the row, total and column go together.
 */
const REPORT_RULES: Array<{ perm: string; keys: RegExp; labels: RegExp; groups?: string[] }> = [
  { perm: "product.view_purchase_price", keys: /cost|cogs|landed/i, labels: /cost|cogs/i },
  { perm: "sale.view_profit_on_sale", keys: /profit|margin/i, labels: /profit|margin/i },
  { perm: "product.view_stock_value", keys: /value|gain|loss/i, labels: /value/i, groups: ["stock"] },
  // what staff earned: the commissions module on and everyone's commission visible (can() checks the module too)
  { perm: "commissions.view_all", keys: /commission/i, labels: /commission/i },
];
// (Branch reports gate every column themselves, by the permission of its own report)
const REPORT_GRANTS = new Set(["location.overview", "report.profit_loss", "report.stock_value", "report.purchases"]);

type ReportShape = { columns: Array<{ key: string }>; rows: Array<Record<string, unknown>>; totals?: Record<string, unknown> | null; kpis?: Array<{ label: string; hint?: string }> };
export function redactReport<T extends ReportShape>(session: Session, def: { perm: string; group: string }, res: T): T {
  if (REPORT_GRANTS.has(def.perm) || def.group === "purchases" || def.perm.startsWith("repair.report") || def.perm === "used_devices.report") return res; // repair / used devices hide cost themselves
  if (def.perm.startsWith("commissions.")) return res; // the commission report is about commission (its own key scopes it)
  const rules = REPORT_RULES.filter((r) => (!r.groups || r.groups.includes(def.group)) && !can(session, r.perm));
  if (!rules.length) return res;
  const hidden = (k: string) => rules.some((r) => r.keys.test(k));
  const drop = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([k]) => !hidden(k)));
  return {
    ...res,
    columns: res.columns.filter((c) => !hidden(c.key)),
    rows: res.rows.map(drop),
    totals: res.totals ? drop(res.totals) : res.totals,
    kpis: res.kpis?.filter((k) => !rules.some((r) => r.labels.test(k.label) || (k.hint != null && r.labels.test(k.hint)))),
  };
}
