import { sql, type SQL } from "drizzle-orm";

/**
 * Which side of a contact that is both customer and supplier a payment belongs to (its customer statement or its
 * supplier statement). Without this, every payment showed on both: paying a customer for the used phone they sold us
 * read as money they owe us on their customer statement.
 *
 * A payment set against a bill or return goes with that document. Otherwise it is the customer's when it came in, or
 * went back out to them as a refund or change; else the supplier's — the same rule as the advance held (heldForContact).
 * `p` is the payments row's alias in the calling query.
 */
export function paymentOnSideSql(p: string, side: "customer" | "supplier"): SQL {
  const a = sql.raw(p);
  const mine = side === "customer" ? sql`('sale', 'sale_return')` : sql`('purchase', 'purchase_return')`;
  return sql`(case
    when exists (select 1 from payment_allocations spa join documents spd on spd.id = spa.document_id where spa.payment_id = ${a}.id and spd.type in ('sale', 'sale_return', 'purchase', 'purchase_return'))
      then exists (select 1 from payment_allocations spa join documents spd on spd.id = spa.document_id where spa.payment_id = ${a}.id and spd.type in ${mine})
    else ((${a}.direction = 'in') <> (${a}.is_refund or ${a}.is_change_return)) = ${sql.raw(side === "customer" ? "true" : "false")}
  end)`;
}
