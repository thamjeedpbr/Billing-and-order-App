import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { customerBalanceSql, spendWallet, walletBalance, walletEntries } from "../src/lib/services/customer-balance";
import { editWalletEntryTx, walletEditSchema } from "../src/lib/services/wallet-post";
import { refreshPaid } from "../src/lib/services/documents";
import { voidDocumentPayments } from "../src/lib/services/sale-post";
import { openBillsDueTx, settleContactSplitTx, splitSchema } from "../src/lib/services/wallet-settle";

/**
 * Customer wallet (advances): paying a bill from it sets earlier payments against the bill — no new money, the
 * account balance does not move. Against DATABASE_URL, in one transaction that is rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("wallet: pay bills from a customer's advance", () => {
  it("pays in full, splits with cash, caps, counts refunds, and settles an old credit bill", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${business.id} and deleted_at is null order by id limit 1`);
        const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${business.id} order by id limit 1`))[0]!;
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
        const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${business.id} limit 1`);
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${business.id} and kind = 'cash' and deleted_at is null limit 1`);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [Number(loc!.id)] } as unknown as Session;
        const L = Number(loc!.id);

        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, 'T-wallet', 'T-WALLET', ${unit!.id}, false) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, 'T-WALLET', 100) returning id`);
        const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', 'T-Wallet', '9000044444') returning id`);
        const C = Number(cust!.id);
        const pay = async (dir: "in" | "out", amount: number, refund = false) => tx.execute(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, is_refund, created_by)
          values (${business.id}, ${L}, ${C}, ${dir}, ${cash!.id}, ${amount}, now() - interval '1 day', ${refund}, ${user.id})`);
        const sale = (qty: number, walletAmount: number, cashAmount = 0) => saleSchema.parse({
          status: "final", subType: "invoice", contactId: C, locationId: L, walletAmount,
          lines: [{ variationId: Number(v!.id), quantity: qty, unitPrice: 100, priceMode: "inclusive" }],
          payments: cashAmount ? [{ paymentMethodId: Number(cash!.id), accountId: null, amount: cashAmount }] : [],
        });
        const doc = async (id: number) => (await tx.execute<{ paid_total: string; payment_status: string }>(sql`select paid_total, payment_status from documents where id = ${id}`))[0]!;
        const wallet = async () => Number(await walletBalance(tx, C));
        const balance = async () => Number((await tx.execute<{ b: string }>(sql`select ${customerBalanceSql(C)} as b`))[0]!.b);
        const moneyRows = async () => Number((await tx.execute<{ n: number }>(sql`select count(*)::int n from payments where contact_id = ${C}`))[0]!.n);

        await pay("in", 1000);
        expect(await wallet()).toBe(1000);
        expect(await balance()).toBe(-1000);

        // 1. a ₹300 bill fully from the wallet: paid, no new payment row, balance −1000 + 300
        const rows0 = await moneyRows();
        const a = await saveSaleTx(tx, session, sale(3, 300));
        expect(a.wallet).toBe("300.00");
        expect((await doc(a.id)).payment_status).toBe("paid");
        expect(await moneyRows()).toBe(rows0);
        expect(await wallet()).toBe(700);
        expect(await balance()).toBe(-700);

        // 2. ₹500 bill: ₹200 from the wallet + ₹300 cash
        const b = await saveSaleTx(tx, session, sale(5, 200, 300));
        expect(Number((await doc(b.id)).paid_total)).toBe(500);
        expect(await wallet()).toBe(500);

        // 3. asking for more than the bill is capped at the bill (₹100 bill, ₹900 asked)
        const c = await saveSaleTx(tx, session, sale(1, 900));
        expect(c.wallet).toBe("100.00");
        expect(await wallet()).toBe(400);

        // 4. a refund paid out of the advance lowers the wallet
        await pay("out", 150, true);
        expect(await wallet()).toBe(250);

        // 5. an older credit bill (₹400, nothing paid) settled from the wallet later: capped at ₹250 available
        const d = await saveSaleTx(tx, session, sale(4, 0));
        expect((await doc(d.id)).payment_status).toBe("due");
        const used = await spendWallet(tx, C, d.id, 1000);
        await refreshPaid(tx, d.id);
        expect(Number(used)).toBe(250);
        expect(Number((await doc(d.id)).paid_total)).toBe(250);
        expect((await doc(d.id)).payment_status).toBe("partial");
        expect(await wallet()).toBe(0);
        // wallet use never changes the account balance: bills 1300 − money in 1300 + refund out 150 = they owe 150
        expect(await balance()).toBe(150);

        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; }
    finally { await client.end(); }
  }, 60_000);
});

run("wallet: suppliers, and cancelling never deletes an advance", () => {
  it("pays a purchase from the supplier wallet; voiding a bill puts wallet money back and keeps part-used advances", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${business.id} and deleted_at is null order by id limit 1`);
        const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${business.id} order by id limit 1`))[0]!;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${business.id} and kind = 'cash' and deleted_at is null limit 1`);
        const L = Number(loc!.id);
        const contact = async (kind: string) => Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, ${kind}, ${"T-" + kind}, '9000055555') returning id`))[0]!.id);
        const pay = async (C: number, dir: "in" | "out", amount: number) => Number((await tx.execute<{ id: number }>(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by)
          values (${business.id}, ${L}, ${C}, ${dir}, ${cash!.id}, ${amount}, now() - interval '2 days', ${user.id}) returning id`))[0]!.id);
        const doc = async (C: number, type: string, status: string, total: number) => Number((await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, contact_id, type, status, doc_date, grand_total, created_by)
          values (${"w" + Math.random()}, ${business.id}, ${L}, ${C}, ${type}, ${status}, now(), ${total}, ${user.id}) returning id`))[0]!.id);
        const alive = async (pid: number) => (await tx.execute<{ d: string | null }>(sql`select deleted_at as d from payments where id = ${pid}`))[0]!.d == null;
        const [userRow] = await tx.select().from(schema.users).where(sql`id = ${user.id}`);
        const session = { user: userRow, business, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const paid = async (id: number) => Number((await tx.execute<{ p: string }>(sql`select paid_total p from documents where id = ${id}`))[0]!.p);

        // Supplier: we paid ₹2,000 ahead; a ₹1,500 purchase is paid from it — no new payment.
        const S = await contact("supplier");
        await pay(S, "out", 2000);
        expect(Number(await walletBalance(tx, S, "supplier"))).toBe(2000);
        expect(Number(await walletBalance(tx, S, "customer"))).toBe(0);    // an "out" payment is not a customer advance
        const pur = await doc(S, "purchase", "received", 1500);
        expect(Number(await spendWallet(tx, S, pur, 1500, "supplier"))).toBe(1500);
        await refreshPaid(tx, pur);
        expect(await paid(pur)).toBe(1500);
        expect(Number(await walletBalance(tx, S, "supplier"))).toBe(500);

        // Customer: ₹1,000 advance; ₹300 of it pays an invoice that is then cancelled with "refund".
        const C = await contact("customer");
        const adv = await pay(C, "in", 1000);
        const inv = await doc(C, "sale", "final", 300);
        await spendWallet(tx, C, inv, 300);
        await refreshPaid(tx, inv);
        expect(Number(await walletBalance(tx, C))).toBe(700);
        await voidDocumentPayments(tx, inv, session);
        expect(await alive(adv)).toBe(true);                               // the ₹1,000 receipt is never deleted
        expect(Number(await walletBalance(tx, C))).toBe(1000);            // the ₹300 is back in the wallet

        // History: every movement, and its running balance ends at the wallet balance (both sides).
        const last = async (id: number, side: "customer" | "supplier") => { const h = await walletEntries(tx, business.id, id, side); return h.length ? Number(h[h.length - 1]!.balance) : 0; };
        await tx.execute(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, is_refund, note, created_by)
          values (${business.id}, ${L}, ${C}, 'out', ${cash!.id}, 250, now(), true, 'Wallet withdrawal — T-customer', ${user.id})`);
        const inv3 = await doc(C, "sale", "final", 100);
        await spendWallet(tx, C, inv3, 100);
        const h = await walletEntries(tx, business.id, C, "customer");
        // (inside one transaction now() is the same instant, so equal-time rows are compared without order)
        expect(h.map((e) => `${e.kind}:${Number(e.amount)}`).sort()).toEqual(["advance:1000", "used:-100", "withdraw:-250"]);
        expect(await last(C, "customer")).toBe(Number(await walletBalance(tx, C)));   // 650
        expect(await last(C, "customer")).toBe(650);
        expect(await last(S, "supplier")).toBe(Number(await walletBalance(tx, S, "supplier")));   // 500

        // A payment made for one bill alone is handed back with it (refund): the original stays, a mirror refund
        // payment records the money leaving, both stay on the bill — so the wallet does not move.
        const inv2 = await doc(C, "sale", "final", 200);
        const own = await pay(C, "in", 200);
        await tx.execute(sql`insert into payment_allocations (payment_id, document_id, amount) values (${own}, ${inv2}, 200)`);
        const before = Number(await walletBalance(tx, C));
        expect(await voidDocumentPayments(tx, inv2, session)).toBe("200.00");
        expect(await alive(own)).toBe(true);
        const [rev] = await tx.execute<{ direction: string; amount: string; is_refund: boolean; allocated: string }>(sql`select direction, amount::text, is_refund,
          (select sum(amount) from payment_allocations where payment_id = p.id)::text as allocated from payments p where refund_of_payment_id = ${own}`);
        expect(rev).toMatchObject({ direction: "out", is_refund: true });
        expect(Number(rev!.amount)).toBe(200); expect(Number(rev!.allocated)).toBe(200);
        expect(Number(await walletBalance(tx, C))).toBe(before);

        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; }
    finally { await client.end(); }
  }, 60_000);
});

run("wallet: correcting the latest entry", () => {
  it("changes only the latest top-up / withdrawal, and never takes the wallet below zero", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${business.id} and deleted_at is null order by id limit 1`);
        const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${business.id} order by id limit 1`))[0]!;
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${business.id} and kind = 'cash' and deleted_at is null limit 1`);
        const session = { user: userRow, business, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [Number(loc!.id)] } as unknown as Session;
        const C = Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', 'T-edit', '9000066666') returning id`))[0]!.id);
        const move = async (dir: "in" | "out", amount: number, daysAgo: number, note: string) => Number((await tx.execute<{ id: number }>(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, is_refund, note, created_by)
          values (${business.id}, ${Number(loc!.id)}, ${C}, ${dir}, ${cash!.id}, ${amount}, now() - make_interval(days => ${daysAgo}), ${dir === "out"}, ${note}, ${user.id}) returning id`))[0]!.id);
        const topUp = await move("in", 1000, 2, "Wallet top-up — T-edit");
        const withdrawal = await move("out", 200, 1, "Wallet withdrawal — T-edit");
        const edit = (paymentId: number, amount: number, kind: "top_up" | "withdraw") => editWalletEntryTx(tx, session,
          walletEditSchema.parse({ contactId: C, side: "customer", paymentId, amount, paymentMethodId: Number(cash!.id), paidAt: new Date(Date.now() - 86_400_000).toISOString(), note: "fixed" }), kind);

        await expect(edit(topUp, 500, "top_up")).rejects.toThrow(/latest/);          // a withdrawal came after it
        expect(Number(await walletBalance(tx, C))).toBe(800);
        const r = await edit(withdrawal, 300, "withdraw");
        expect(r.balance).toBe("700.00");
        const h = await walletEntries(tx, business.id, C, "customer");
        expect(h.at(-1)).toMatchObject({ kind: "withdraw", amount: "-300.00", balance: "700.00", paymentId: withdrawal, note: "Wallet withdrawal — T-edit · fixed" });
        await expect(edit(withdrawal, 1500, "withdraw")).rejects.toThrow(/did not have/);  // more than the wallet held

        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; }
    finally { await client.end(); }
  }, 60_000);
});

run("wallet: Receive payment / Pay supplier uses the wallet on open bills", () => {
  it("wallet first on the bills, new money for the rest; wallet alone; never more than the bills owe; suppliers too", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${business.id} and deleted_at is null order by id limit 1`);
        const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${business.id} order by id limit 1`))[0]!;
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${business.id} and kind = 'cash' and deleted_at is null limit 1`);
        const L = Number(loc!.id);
        const session = { user: userRow, business, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const contact = async (kind: string) => Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, ${kind}, ${"T-settle-" + kind}, '9000077777') returning id`))[0]!.id);
        const pay = async (C: number, dir: "in" | "out", amount: number) => tx.execute(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by)
          values (${business.id}, ${L}, ${C}, ${dir}, ${cash!.id}, ${amount}, now() - interval '2 days', ${user.id})`);
        const doc = async (C: number, type: string, status: string, total: number) => Number((await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, contact_id, type, status, doc_date, grand_total, created_by)
          values (${"s" + Math.random()}, ${business.id}, ${L}, ${C}, ${type}, ${status}, now() - interval '1 day', ${total}, ${user.id}) returning id`))[0]!.id);
        const paid = async (id: number) => Number((await tx.execute<{ p: string }>(sql`select paid_total p from documents where id = ${id}`))[0]!.p);
        const balance = async (C: number) => Number((await tx.execute<{ b: string }>(sql`select ${customerBalanceSql(C)} as b`))[0]!.b);
        const settle = (C: number, direction: "in" | "out", wallet: number, cashAmt: number) => settleContactSplitTx(tx, session, splitSchema.parse({
          contactId: C, direction, paidAt: new Date().toISOString(), wallet,
          lines: cashAmt ? [{ paymentMethodId: Number(cash!.id), accountId: null, amount: cashAmt }] : [],
        }));

        // ₹1,000 bill, ₹400 in the wallet: the balance says ₹600. Wallet ₹400 + cash ₹600 clears the bill and empties the wallet.
        const C = await contact("customer");
        await pay(C, "in", 400);
        const bill = await doc(C, "sale", "final", 1000);
        expect(await balance(C)).toBe(600);
        expect(Number(await openBillsDueTx(tx, session, C, "customer"))).toBe(1000);
        const r = await settle(C, "in", 400, 600);
        expect(r).toMatchObject({ total: "600.00", wallet: "400.00", unallocated: "0.00" });
        expect(await paid(bill)).toBe(1000);
        expect(Number(await walletBalance(tx, C))).toBe(0);
        expect(await balance(C)).toBe(0);

        // Wallet alone (no new money): ₹1,500 wallet, ₹1,000 bill → bill paid, ₹500 stays in the wallet.
        const C2 = await contact("customer");
        await pay(C2, "in", 1500);
        const bill2 = await doc(C2, "sale", "final", 1000);
        expect(await settle(C2, "in", 1000, 0)).toMatchObject({ total: "0.00", wallet: "1000.00", voucherNo: null });
        expect(await paid(bill2)).toBe(1000);
        expect(Number(await walletBalance(tx, C2))).toBe(500);
        // More wallet than the open bills owe is refused (nothing left open now).
        await expect(settle(C2, "in", 200, 0)).rejects.toThrow(/of the wallet can go on open bills/);

        // Supplier: we paid ₹300 ahead; an ₹800 purchase is paid with ₹300 from the wallet + ₹500 cash.
        const S = await contact("supplier");
        await pay(S, "out", 300);
        const pur = await doc(S, "purchase", "received", 800);
        expect(await settle(S, "out", 300, 500)).toMatchObject({ total: "500.00", wallet: "300.00" });
        expect(await paid(pur)).toBe(800);
        expect(Number(await walletBalance(tx, S, "supplier"))).toBe(0);

        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; }
    finally { await client.end(); }
  }, 60_000);
});
