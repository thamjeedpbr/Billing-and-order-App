import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "./stock";

/**
 * The next free contact code (CU0001 / SU0001): the highest numeric suffix + 1 — a row count repeats a code as soon as
 * someone types one by hand or a contact is removed. Shared by the contact form and the shop-front sign-in.
 */
export async function nextContactCode(db: Pick<Tx, "execute">, businessId: number, kind: string) {
  const prefix = kind === "supplier" ? "SU" : "CU";
  const r = await db.execute<{ n: number }>(sql`select coalesce(max(substring(code from ${"^" + prefix + "([0-9]+)$"})::bigint), 0)::int as n from contacts where business_id = ${businessId} and code ~ ${"^" + prefix + "[0-9]+$"}`);
  return `${prefix}${String((r[0]?.n ?? 0) + 1).padStart(4, "0")}`;
}
