import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { nextNumber } from "../src/lib/services/numbering";

/**
 * nextNumber's first series is business-wide: two locations numbering the same kind of record for the first time share
 * one series, so they can never both make "RENT-26-0001" (numbers are unique per business). A series set up for one
 * location is still used there. Rolled back against TEST_DATABASE_URL.
 */
const url = process.env.TEST_DATABASE_URL;
const d = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function inRollback(fn: (tx: never) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1, onnotice: () => {} });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { await fn(tx as never); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

d("nextNumber: first series is business-wide", () => {
  it("two locations share one series; a location's own series still wins", async () => {
    await inRollback(async (tx: never) => {
      const t = tx as unknown as { execute: <T>(q: ReturnType<typeof sql>) => Promise<T[]> };
      const [b] = await t.execute<{ id: number }>(sql`select id from businesses order by id limit 1`);
      const bid = Number(b!.id);
      await t.execute(sql`delete from number_sequences where business_id = ${bid} and doc_type = 'rental'`);
      const [l1] = await t.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} order by id limit 1`);
      const [l2] = await t.execute<{ id: number }>(sql`insert into locations (business_id, name) select business_id, 'Numbering test two' from locations where id = ${Number(l1!.id)} returning id`);
      const opts = { businessId: bid, docType: "rental", fyStartMonth: 4, timeZone: "Asia/Kolkata" };
      const a = await nextNumber(tx, { ...opts, locationId: Number(l1!.id) });
      const c = await nextNumber(tx, { ...opts, locationId: Number(l2!.id) });
      expect(a).not.toBe(c);
      const rows = await t.execute<{ location_id: number | null }>(sql`select location_id from number_sequences where business_id = ${bid} and doc_type = 'rental'`);
      expect(rows).toEqual([{ location_id: null }]);
      // a series made for location Two (own prefix) is used there, and only there
      await t.execute(sql`insert into number_sequences (business_id, location_id, doc_type, name, prefix, pattern, seq_padding, next_number, reset_period, is_default)
        values (${bid}, ${Number(l2!.id)}, 'rental', 'Two', 'R2-', '{prefix}{seq}', 3, 1, 'never', true)`);
      expect(await nextNumber(tx, { ...opts, locationId: Number(l2!.id) })).toBe("R2-001");
      expect(await nextNumber(tx, { ...opts, locationId: Number(l1!.id) })).not.toMatch(/^R2-/);
    });
  });
});
