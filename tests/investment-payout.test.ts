import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { createPurchaseTx, headerSchema } from "../src/lib/services/purchase-post";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { spendableWallet, walletBalance } from "../src/lib/services/customer-balance";
import { createInvestorTx, investorSchema, lockSchema, moveLockTx } from "../src/lib/services/investors";
import { dealSchema, payWithInvestorsTx, settleDealTx } from "../src/lib/services/investment-deals";
import { contactLedger } from "../src/lib/services/ledger";

vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));

/**
 * Settling from the investment portal, per investor: A is paid out (capital + profit handed over, so it leaves the
 * wallet and their contact statement shows Investment return · capital, Investment profit and Investment return paid),
 * B keeps it in the wallet (locked as it was). Against DATABASE_URL, rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("investments: settle and pay out", () => {
  it("pays one investor out and keeps the other's money in the wallet", async () => {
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
        const [walkIn] = await tx.execute<{ id: number }>(sql`select id from contacts where business_id = ${business.id} and is_default limit 1`);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [Number(loc!.id)] } as unknown as Session;
        const L = Number(loc!.id), CASH = Number(cash!.id);
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: business.timeZone ?? "Asia/Kolkata" }).format(new Date());

        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, 'T-Oil', 'T-OIL-PO', ${unit!.id}, true) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, 'T-OIL-PO', 15) returning id`);
        const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'supplier', 'T-Oil Mill', '9000088880') returning id`);
        const mk = async (name: string, mobile: string, money: number) => {
          const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', ${name}, ${mobile}) returning id`);
          await tx.execute(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by) values (${business.id}, ${L}, ${c!.id}, 'in', ${CASH}, ${money}, now() - interval '1 day', ${user.id})`);
          const { id } = await createInvestorTx(tx, session, investorSchema.parse({ contactId: Number(c!.id), defaultSharePct: 50 }));
          await moveLockTx(tx, session, lockSchema.parse({ id, amount: null }), "lock");
          return { id, contactId: Number(c!.id) };
        };
        const A = await mk("T-Inv PA", "9000088881", 600), B = await mk("T-Inv PB", "9000088882", 400);
        const V = Number(v!.id);
        // 100 at 10 = 1,000: A 600, B 400, each at 50%
        const pur = await createPurchaseTx(tx, session, headerSchema.parse({ contactId: Number(sup!.id), locationId: L, docDate: today, receiveNow: true, lines: [{ variationId: V, quantity: 100, unitPrice: 10, priceMode: "inclusive" }] }), { amount: 0, paymentMethodId: null, accountId: null, referenceNo: null });
        const deal = await payWithInvestorsTx(tx, session, dealSchema.parse({ purchaseId: pur.id, paidAt: today, paymentMethodId: CASH, stakes: [{ investorId: A.id, amount: 600, sharePct: 50 }, { investorId: B.id, amount: 400, sharePct: 50 }] }));
        // all 100 sold at 15: profit 500 → A 500 × 60% × 50% = 150, B 100
        await saveSaleTx(tx, session, saleSchema.parse({ status: "final", subType: "invoice", contactId: Number(walkIn!.id), locationId: L, lines: [{ variationId: V, quantity: 100, unitPrice: 15, priceMode: "inclusive" }], payments: [{ paymentMethodId: CASH, accountId: null, amount: 1500 }] }));

        const r = await settleDealTx(tx, session, { id: deal.id, paidAt: today, modes: [{ investorId: A.id, mode: "pay" }, { investorId: B.id, mode: "keep" }] });
        expect(r).toMatchObject({ toInvestors: "250.00", paidOut: 1 });

        // A: 600 + 150 handed over — nothing left with us, nothing locked
        expect(Number(await walletBalance(tx, A.contactId))).toBe(0);
        const [ia] = await tx.execute<{ locked_amount: string; invested_amount: string }>(sql`select locked_amount, invested_amount from investors where id = ${A.id}`);
        expect([Number(ia!.locked_amount), Number(ia!.invested_amount)]).toEqual([0, 0]);
        const [out] = await tx.execute<{ amount: string; direction: string; is_refund: boolean; ref_type: string; note: string }>(sql`select amount, direction, is_refund, ref_type, note from payments where contact_id = ${A.contactId} and direction = 'out'`);
        expect(out).toMatchObject({ amount: "750.0000", direction: "out", is_refund: true, ref_type: "investment_deal" });
        expect(out!.note).toContain("capital 600.00 + profit 150.00");
        const kinds = await tx.execute<{ kind: string }>(sql`select kind from investor_entries where investor_id = ${A.id} order by id`);
        expect(kinds.map((k) => k.kind)).toEqual(["lock", "invest", "capital_return", "profit", "payout"]);
        // A's statement: Investment return (capital) in, the profit in, the pay-out out — and it closes at 0
        const led = await contactLedger(tx, A.contactId, "customer");
        const inv = led.rows.filter((x) => x.kind === "investment").map((x) => `${x.note}|${x.debit}/${x.credit}`);
        expect(inv.some((x) => x.startsWith(`Investment return · ${deal.dealNo} (capital)|/600.00`))).toBe(true);
        expect(inv.some((x) => x.startsWith(`Investment profit — ${deal.dealNo}|/150.00`))).toBe(true);
        expect(inv.some((x) => x.startsWith(`Investment return paid — ${deal.dealNo}`) && x.endsWith("750.00/"))).toBe(true);
        // in the order they happened: capital back, then the profit, then the pay-out
        const at = (pre: string) => inv.findIndex((x) => x.startsWith(pre));
        const seq = [at(`Investment return · ${deal.dealNo}`), at(`Investment profit — ${deal.dealNo}`), at(`Investment return paid — ${deal.dealNo}`)];
        expect(seq[0]).toBeGreaterThanOrEqual(0);
        expect(seq).toEqual([...seq].sort((a, b) => a - b)); // rows run oldest first
        expect(led.closing).toBe("0.00");

        // B: capital locked again (ready for the next deal), the profit free in the wallet
        expect(Number(await walletBalance(tx, B.contactId))).toBe(500);
        expect(Number(await spendableWallet(tx, B.contactId))).toBe(100);
        await expectContactBooks(tx);
        throw ROLLBACK;
      }).catch((e) => { if (e !== ROLLBACK) throw e; });
    } finally { await client.end(); }
  }, 60000);
});
