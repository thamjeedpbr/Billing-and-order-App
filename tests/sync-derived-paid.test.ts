import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { rebuildDerived } from "../src/lib/sync/derived";

/**
 * A synced bill's paid total is rebuilt on arrival (lib/sync/derived.ts) by the same rule as refreshPaid
 * (services/documents.ts): a cancelled bill keeps its payment and the refund that handed it back allocated, yet reads
 * as unpaid; an expense put on a contact's account counts as settled. One transaction, rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("sync: derived paid totals follow refreshPaid", () => {
  it("reads a cancelled bill as unpaid and an on-account expense as paid", async () => {
    const sql = postgres(url!, { prepare: false, max: 1 });
    try {
      await sql.begin(async (tx) => {
        const [b] = await tx<{ id: string }[]>`select id::text from businesses order by id limit 1`;
        const bid = Number(b!.id);
        const [l] = await tx<{ id: string }[]>`select id::text from locations where business_id = ${bid} order by id limit 1`;
        const [u] = await tx<{ id: string }[]>`select id::text from users where business_id = ${bid} order by id limit 1`;
        const [pm] = await tx<{ id: string }[]>`select id::text from payment_methods where business_id = ${bid} and deleted_at is null limit 1`;
        const doc = async (type: string, status: string, total: number, meta: object = {}) => Number((await tx<{ id: string }[]>`insert into documents (public_id, business_id, location_id, type, status, doc_date, subtotal, grand_total, created_by, meta)
          values (${"t" + Math.random()}, ${bid}, ${l!.id}, ${type}, ${status}, now(), ${total}, ${total}, ${u!.id}, ${tx.json(meta as never)}) returning id::text`)[0]!.id);
        const pay = async (direction: string, docId: number, amount: number, refund = false) => {
          const [p] = await tx<{ id: string }[]>`insert into payments (business_id, location_id, direction, payment_method_id, amount, paid_at, is_refund, created_by)
            values (${bid}, ${l!.id}, ${direction}, ${pm!.id}, ${amount}, now(), ${refund}, ${u!.id}) returning id::text`;
          await tx`insert into payment_allocations (payment_id, document_id, amount) values (${p!.id}, ${docId}, ${amount})`;
        };
        const paid = async (id: number) => (await tx<{ p: string; s: string }[]>`select paid_total::text p, payment_status s from documents where id = ${id}`)[0]!;

        // a cancelled bill: its 1,000 payment and the refund that handed it back both stay allocated
        const bill = await doc("sale", "cancelled", 1000);
        await pay("in", bill, 1000); await pay("out", bill, 1000, true);
        // a live bill paid 400 of 1,000
        const live = await doc("sale", "final", 1000);
        await pay("in", live, 400);
        // an expense of 300 put on a supplier's account
        const exp = await doc("expense", "final", 300, { onAccount: "300" });
        await tx`update documents set paid_total = 999 where id in (${bill}, ${live}, ${exp})`;

        await rebuildDerived(tx, bid, [], [String(bill), String(live), String(exp)]);
        expect(await paid(bill)).toMatchObject({ s: "due" });
        expect(Number((await paid(bill)).p)).toBe(0);
        expect(Number((await paid(live)).p)).toBe(400);
        expect(await paid(exp)).toMatchObject({ s: "paid" });
        expect(Number((await paid(exp)).p)).toBe(300);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; }
    finally { await sql.end(); }
  }, 60_000);
});
