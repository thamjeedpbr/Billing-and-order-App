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
    { perm: "used_devices.view_buy_price", keys: /buy|cost|purchase|profit|margin|refurb/i },
    { perm: "used_devices.view_seller", keys: /seller|id_proof|idProof|kyc/i },
  ],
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

/** Secrets no assistant needs, whatever the role: lock codes, tokens, hashes. Applied to every fetched record. */
const ALWAYS = /lock_?secret|lock_?code|pattern_?lock|token|hash|password|pin$/i;
export const dropSecrets = <T>(value: T): T => strip(value, ALWAYS) as T;
