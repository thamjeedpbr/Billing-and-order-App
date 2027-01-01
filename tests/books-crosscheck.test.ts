import "../src/lib/env/load";
import { appendFileSync } from "node:fs";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { ReportFilters, Row } from "../src/lib/reports/types";
import { REPORTS } from "../src/lib/reports/registry";
import type { ReportResult } from "../src/lib/reports/types";
import { ledgerBalances } from "../src/lib/services/gl";
import { balanceSheet, trialBalance } from "../src/lib/services/accounts-reports";
import { paymentAccountStatement } from "../src/lib/services/account-statement";
import { expectBooks } from "./support/contact-check";
import type { Tx } from "../src/lib/services/stock";
import { createPurchaseTx, headerSchema } from "../src/lib/services/purchase-post";
import { saveSaleTx, cancelSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { createSaleReturnTx, saleReturnSchema, createPurchaseReturnTx, purchaseReturnSchema } from "../src/lib/services/return-post";
import { deletePayment } from "../src/lib/services/purchases";
import { dashKpis } from "../src/lib/services/dashboard";
import { rebuildDerived } from "../src/lib/sync/derived";
import { createExpenseTx } from "../src/lib/services/expense-post";
import { profitModulePanel } from "../src/lib/services/reports/profit-modules";

/**
 * Books cross-check (2026-12-06): a real day of trade — two purchases at two prices, a sale across both batches, a
 * credit note, a debit note, a sale whose payment is deleted, a cancelled sale and a sale on credit — then every report
 * runs, and P&L, profit by day, profit by item, the stock reports, the ledger and the sync rebuild must agree.
 * Writes to the database, so it runs only when asked: BOOKS_CROSSCHECK=1 with TEST_DATABASE_URL set to a throwaway database.
 */
const h = vi.hoisted(() => ({ session: null as unknown }));
vi.mock("@/lib/auth/session", async (orig) => {
  const m = await orig<typeof import("../src/lib/auth/session")>();
  const get = async () => h.session as Session;
  return { ...m, assertServerSession: () => {}, getSession: get, requireSession: get, requirePermission: async () => h.session as Session };
});
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));
const dump = (...a: unknown[]) => { if (process.env.BOOKS_DUMP) appendFileSync(process.env.BOOKS_DUMP, a.map((x) => typeof x === "string" ? x : JSON.stringify(x, null, 1)).join(" ") + "\n"); };
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url && process.env.BOOKS_CROSSCHECK ? describe : describe.skip;

run("books cross-check", () => {
  it("every report runs and the figures agree", { timeout: 180_000, retry: 0 }, async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    const business = (await db.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
    const bid = business.id, tz = business.timeZone;
    const [loc] = await db.execute<{ id: number }>(sql`select id::int from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
    const userRow = (await db.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
    const [unit] = await db.execute<{ id: number }>(sql`select id::int from units where business_id = ${bid} limit 1`);
    const [cash] = await db.execute<{ id: number }>(sql`select id::int from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
    const [nl] = await db.execute<{ id: number }>(sql`insert into locations (business_id, name) values (${bid}, ${"Run " + Math.random().toString(36).slice(2, 7)}) returning id::int`);
    void loc;
    const L = Number(nl!.id), CASH = Number(cash!.id);
    const session = { user: { ...userRow, defaultLocationId: L, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30, booksLockedUntil: null, enabledModules: { ...(business.enabledModules ?? {}), repair: true, used_devices: true, rental: false },
      settings: { ...((business.settings ?? {}) as object), pos: { ...(((business.settings ?? {}) as { pos?: object }).pos ?? {}), round_to_whole: true } } },
      permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
    h.session = session;
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
    const tx = <T>(fn: (t: Tx) => Promise<T>) => db.transaction((t) => fn(t as unknown as Tx));
    await db.execute(sql`update businesses set books_locked_until = null where id = ${bid}`);
    await db.execute(sql`update cash_registers set status = 'closed', closed_at = now() where status = 'open'`);

    const tag = Math.random().toString(36).slice(2, 7);
    const [p] = await db.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${bid}, ${"X-" + tag}, ${"X-" + tag}, ${unit!.id}, true) returning id::int`);
    const [v] = await db.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, ${"X-" + tag}, 150) returning id::int`);
    const V = Number(v!.id);
    const [sup] = await db.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'supplier', ${"Sup " + tag}, ${"91" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}) returning id::int`);
    const [cust] = await db.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', ${"Cust " + tag}, ${"92" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}) returning id::int`);
    const lineOf = async (docId: number) => Number((await db.execute<{ id: number }>(sql`select id::int from document_lines where document_id = ${docId} order by id limit 1`))[0]!.id);
    const buy = (qty: number, price: number, pay = 0) => tx((t) => createPurchaseTx(t, session, headerSchema.parse({ contactId: Number(sup!.id), locationId: L, docDate: today, receiveNow: true,
      lines: [{ variationId: V, quantity: qty, unitPrice: price, priceMode: "exclusive" }] }), { amount: pay, paymentMethodId: pay ? CASH : null, accountId: null, referenceNo: null }));
    const sell = (qty: number, pay = 0) => tx((t) => saveSaleTx(t, session, saleSchema.parse({ id: null, status: "final", subType: "invoice", contactId: Number(cust!.id), locationId: L, docDate: today,
      lines: [{ variationId: V, quantity: qty, unitPrice: 150, priceMode: "inclusive" }], payments: pay ? [{ paymentMethodId: CASH, accountId: null, amount: pay }] : [] })));

    // ── the day's trade ──────────────────────────────────────────────────────────────────────────────────────────
    const p1 = await buy(10, 100);            // owed 1,000
    const p2 = await buy(5, 120, 600);        // paid 600
    const s1 = await sell(12, 1800);          // FIFO: 10 × 100 + 2 × 120 = 1,240
    const s1Line = await lineOf(s1.id);
    await tx((t) => createSaleReturnTx(t, session, saleReturnSchema.parse({ saleId: s1.id, docDate: today, notes: null, refundNow: true, paymentMethodId: CASH, accountId: null,
      lines: [{ lineId: s1Line, quantity: 2, resalable: true, note: null }] })));
    const p2Line = await lineOf(p2.id);
    await tx((t) => createPurchaseReturnTx(t, session, purchaseReturnSchema.parse({ purchaseId: p2.id, docDate: today, lines: [{ lineId: p2Line, quantity: 1 }] })));
    // the 600 paid on the second purchase is deleted (purchases › Delete payment): it owes again
    const [p2pay] = await db.execute<{ id: number }>(sql`select payment_id::int id from payment_allocations where document_id = ${p2.id}`);
    const del = await deletePayment({ paymentId: Number(p2pay!.id), reason: "entered twice" });
    expect(del).toMatchObject({ ok: true });
    // a sale on credit
    const s2 = await sell(1);
    // a sale paid and cancelled the same day: no revenue, no cost, money handed back
    const s3 = await sell(1, 150);
    await tx((t) => cancelSaleTx(t, session, s3.id, "test", "refund"));
    // a sale on credit
    await sell(1);
    // a service bill with charges and a round-off: 149.60 + shipping 40 + packing 10 = 199.60, rounded to 200
    const [sp] = await db.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${bid}, ${"Svc-" + tag}, ${"SVC-" + tag}, ${unit!.id}, false) returning id::int`);
    const [sv] = await db.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku) values (${bid}, ${sp!.id}, ${"SVC-" + tag}) returning id::int`);
    const svc = (price: number, extra: object = {}) => tx((t) => saveSaleTx(t, session, saleSchema.parse({ id: null, status: "final", subType: "invoice", contactId: Number(cust!.id), locationId: L, docDate: today,
      lines: [{ variationId: Number(sv!.id), quantity: 1, unitPrice: price, priceMode: "inclusive" }], payments: [], ...extra })));
    const s5 = await svc(149.6, { shippingCharges: 40, otherCharges: [{ label: "Packing", amount: 10 }] });
    const [r5] = await db.execute<{ ro: string; g: string }>(sql`select round_off::text ro, grand_total::text g from documents where id = ${s5.id}`);
    expect([Number(r5!.ro), Number(r5!.g)]).toEqual([0.4, 200]);
    // a repair bill of 500 with an outside part the shop bought for 300 (no stock)
    const s6 = await svc(500, { subType: "repair" });
    const [job] = await db.execute<{ id: number }>(sql`insert into repair_jobs (business_id, location_id, job_no, contact_id, public_token, created_by) values (${bid}, ${L}, ${"J-" + tag}, ${cust!.id}, ${"t" + tag + Math.random()}, ${userRow.id}) returning id::int`);
    await db.execute(sql`insert into repair_line_costs (document_line_id, business_id, job_id, unit_cost) values (${await lineOf(s6.id)}, ${bid}, ${job!.id}, 300)`);

    // a used phone sold for 1000 (no stock tracked here, so no cost); staff pay 1000 counted under Repairs; rent 500 (shared)
    const [up] = await db.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, is_used) values (${bid}, ${"Used-" + tag}, ${"USED-" + tag}, ${unit!.id}, false, true) returning id::int`);
    const [uv] = await db.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku) values (${bid}, ${up!.id}, ${"USED-" + tag}) returning id::int`);
    await tx((t) => saveSaleTx(t, session, saleSchema.parse({ id: null, status: "final", subType: "invoice", contactId: Number(cust!.id), locationId: L, docDate: today,
      lines: [{ variationId: Number(uv!.id), quantity: 1, unitPrice: 1000, priceMode: "inclusive" }], payments: [] })));
    await db.execute(sql`insert into staff_profiles (user_id, business_id, pl_module) values (${userRow.id}, ${bid}, 'repair') on conflict (user_id) do update set pl_module = 'repair'`);
    const [cat] = await db.execute<{ id: number }>(sql`select id::int from expense_categories where business_id = ${bid} order by id limit 1`);
    const expense = (amount: number, forUser: number | null) => tx((t) => createExpenseTx(t, session, { expenseCategoryId: Number(cat!.id), locationId: L, docDate: today, amount, taxAmount: 0, contactId: null,
      expenseForUserId: forUser, referenceNo: null, notes: "cross-check", payNow: true, paymentMethodId: CASH, accountId: null, paymentRef: null } as never));
    await expense(1000, Number(userRow.id));
    await expense(500, null);

    // ── expected ─────────────────────────────────────────────────────────────────────────────────────────────────
    const netSales = 12 * 150 - 2 * 150 + 150 + 150 + 149.6 + 0.4 + 500 + 1000;     // s1 − return + s2 + s4 + s5 (with its round-off) + s6 + the used phone
    const expenses = 1500;
    const charges = 50, outside = 300;
    void s2;
    const [mv] = await db.execute<{ cogs: string; onhand: string; layers: string; lqty: string; pret: string; levels: string }>(sql`select
        (select coalesce(sum(-m.quantity * coalesce(m.unit_cost, 0)), 0) from stock_movements m left join document_lines cl on cl.id = m.document_line_id left join documents cd on cd.id = cl.document_id
          where m.variation_id = ${V} and m.type in ('sale', 'sale_return') and coalesce(cd.status, '') not in ('cancelled', 'superseded'))::text cogs,
        (select coalesce(sum(quantity), 0) from stock_movements where variation_id = ${V})::text onhand,
        (select coalesce(sum(qty_remaining * unit_cost), 0) from stock_layers where variation_id = ${V})::text layers,
        (select coalesce(sum(qty_remaining), 0) from stock_layers where variation_id = ${V})::text lqty,
        (select coalesce(sum(-quantity * coalesce(unit_cost, 0)), 0) from stock_movements where variation_id = ${V} and type = 'purchase_return')::text pret,
        (select coalesce(sum(qty_on_hand), 0) from stock_levels where variation_id = ${V})::text levels`);
    const cogs = Number(mv!.cogs);
    expect(Number(mv!.onhand)).toBe(10 + 5 - 12 + 2 - 1 - 1 - 1 + 1 - 1);   // s3 sold 1 and its cancel put it back → 2
    expect(Number(mv!.lqty)).toBe(Number(mv!.onhand));                       // batches hold exactly what's on hand
    expect(Number(mv!.levels)).toBe(Number(mv!.onhand));                     // stock_levels = the ledger
    // every rupee bought is either still in the batches, sold (net of returns) or sent back
    expect(Number(mv!.layers) + cogs + Number(mv!.pret)).toBeCloseTo(1000 + 600, 2);
    dump("movements", await db.execute(sql`select type, quantity::text q, unit_cost::text c, document_id::int d from stock_movements where variation_id = ${V} order by id`));

    // ── every report runs ───────────────────────────────────────────────────────────────────────────────────────
    const f = (params: Record<string, string> = {}, view = ""): ReportFilters => ({ from: today, to: today, range: "custom", locationId: L, params, tz, sort: "", view, q: "" });
    const failures: string[] = [];
    const out = new Map<string, ReportResult>();
    for (const r of REPORTS) {
      if (!r.run) continue;
      const views = r.views?.length ? r.views.map((x) => x.value) : [""];
      let params: Record<string, string> = {};
      try { const ps = r.params ? await r.params(session) : []; params = Object.fromEntries(ps.filter((x) => x.default).map((x) => [x.key, x.default!])); } catch (e) { failures.push(`${r.slug} params: ${(e as Error).message}`); }
      for (const view of views) {
        try { out.set(`${r.slug}${view ? ":" + view : ""}`, await r.run(session, f(params, view))); }
        catch (e) { failures.push(`${r.slug}${view ? ":" + view : ""}: ${(e as Error).message.split("\n")[0]} ${String((e as { cause?: Error }).cause?.message ?? "")}`); }
      }
    }
    dump(`reports run: ${out.size}, failed: ${failures.length}`);
    expect(failures).toEqual([]);

    const kpi = (slug: string, label: string) => Number(out.get(slug)!.kpis!.find((k) => k.label === label)!.value);
    const sum = (rows: Row[], key: string) => rows.reduce((a, r) => a + Number(r[key] ?? 0), 0);

    // P&L
    expect(kpi("profit-loss:statement", "Net sales")).toBeCloseTo(netSales, 2);
    const gross = netSales + charges - cogs - outside;
    expect(kpi("profit-loss:statement", "Gross profit")).toBeCloseTo(gross, 2);
    expect(kpi("profit-loss:statement", "Net profit")).toBeCloseTo(gross - expenses, 2);
    const plRow = (item: string) => Number(out.get("profit-loss:statement")!.rows.find((r) => r.item === item)!.amount);
    expect(plRow("Outside parts bought for repair jobs")).toBeCloseTo(outside, 2);
    expect(plRow("Delivery & other charges collected")).toBeCloseTo(charges, 2);
    expect(plRow("Round-off")).toBeCloseTo(0.4, 2);
    // profit by day = P&L, line for line
    const byDay = out.get("profit-by-day")!;
    expect(sum(byDay.rows, "net_sales")).toBeCloseTo(netSales, 2);
    expect(sum(byDay.rows, "charges")).toBeCloseTo(charges, 2);
    expect(sum(byDay.rows, "cogs")).toBeCloseTo(cogs + outside, 2);
    expect(sum(byDay.rows, "gross_profit")).toBeCloseTo(gross, 2);
    expect(sum(byDay.rows, "net_profit")).toBeCloseTo(gross - expenses, 2);
    // P&L by module: the modules add up to the statement, line by line (split by income, the default)
    const byMod = out.get("profit-loss:module")!;
    const modRow = (label: string) => byMod.rows.find((r) => r.module === label)!;
    expect(byMod.rows.map((r) => r.module)).toEqual(["Shop sales", "Repairs", "Used phones"]);
    expect(sum(byMod.rows, "income")).toBeCloseTo(netSales + charges, 2);
    expect(sum(byMod.rows, "gross_profit")).toBeCloseTo(gross, 2);
    expect(sum(byMod.rows, "net_profit")).toBeCloseTo(gross - expenses, 2);
    expect(Number(byMod.totals!.net_profit)).toBeCloseTo(gross - expenses, 2);
    expect(Number(modRow("Repairs").income)).toBeCloseTo(500, 2);
    expect(Number(modRow("Repairs").cogs)).toBeCloseTo(outside, 2);
    expect(Number(modRow("Repairs").own_costs)).toBeCloseTo(1000, 2);     // the person counted under Repairs
    expect(Number(modRow("Used phones").income)).toBeCloseTo(1000, 2);
    expect(Number(modRow("Shop sales").own_costs)).toBeCloseTo(0, 2);
    expect(sum(byMod.rows, "shared_costs")).toBeCloseTo(500, 2);          // the rent, split by income
    expect(Number(modRow("Used phones").shared_costs)).toBeCloseTo(500 * 1000 / (netSales + charges), 2);
    // other split rules keep the total; "don't split" puts the shared costs on their own line
    for (const split of ["gross", "none", "fixed"]) {
      const r = (await REPORTS.find((x) => x.slug === "profit-loss")!.run!(session, f({ split }, "module")));
      expect(sum(r.rows, "net_profit")).toBeCloseTo(gross - expenses, 2);
      if (split === "none") expect(r.rows.at(-1)!.shared_costs).toBe("500.00");
    }
    // the Repairs panel: the same sum, and its one bill
    const panel = (await profitModulePanel(session, f({}, "module"), "repair"))!;
    expect(Number(panel.steps!.at(-1)!.amount)).toBeCloseTo(Number(modRow("Repairs").net_profit), 2);
    const bills = panel.tabs.find((x) => x.label === "Bills")!.result.rows;
    expect(bills.map((b) => [Number(b.income), Number(b.cost)])).toEqual([[500, 300]]);
    expect(await profitModulePanel(session, f({}, "module"), "rental")).toBeNull();   // switched off
    dump("by module", byMod.rows);
    // Z report: net sales, net purchases and expenses are the P&L's; sales in hand = net sales + charges − net purchases − expenses
    const zRow = (item: string) => Number(out.get("z-report")!.rows.find((r) => r.item === item)!.amount);
    expect(zRow("Net sales")).toBeCloseTo(netSales, 2);
    expect(zRow("Net purchases")).toBeCloseTo(plRow("Net purchases"), 2);
    expect(zRow("Expenses")).toBeCloseTo(expenses, 2);
    expect(zRow("Delivery & other charges")).toBeCloseTo(charges, 2);
    expect(zRow("Sales in hand")).toBeCloseTo(netSales + charges - plRow("Net purchases") - expenses, 2);
    // items report: the stocked item's lots went out on s1 (12, 2 back), s2 and s4 (s3 was cancelled) — their cost is the FIFO cost of goods
    const items = out.get("items-report:all")!.rows.filter((r) => String(r.item).includes(tag));
    expect(sum(items, "qty")).toBeCloseTo(12 - 2 + 1 + 1, 4);
    expect(sum(items, "cost")).toBeCloseTo(cogs, 2);
    expect(sum(items, "amount")).toBeCloseTo((12 - 2 + 1 + 1) * 150, 2);
    expect(new Set(items.map((r) => r.supplier))).toEqual(new Set([`Sup ${tag}`]));
    // product purchase vs sale: this month's received purchases less the debit note, sales less the credit note, and stock now
    const ps = out.get("product-purchase-sale")!.rows.find((r) => String(r.product) === `X-${tag}`)!;
    expect([Number(ps.bought), Number(ps.sold), Number(ps.stock)]).toEqual([10 + 5 - 1, 12 - 2 + 1 + 1, Number(mv!.onhand)]);
    expect(ps.grp).toBe(`Sup ${tag}`);
    // profit by item: the same cost of goods (it shows line revenue, before charges and round-off)
    expect(kpi("sales-profit", "Cost of goods")).toBeCloseTo(cogs + outside, 1);
    expect(kpi("sales-profit", "Revenue (exc tax)")).toBeCloseTo(netSales - 0.4, 2);
    // dashboard's gross-profit tile = the P&L's
    const dk = await dashKpis(session, { ...f(), from: today.slice(0, 8) + "01" }, { sales: false, purchases: false, expenses: false, profit: true, receivable: false, payable: false, stockValue: false } as never);
    expect(Number(dk.profit)).toBeCloseTo(gross, 2);
    dump("P&L", { netSales, cogs, gross: netSales - cogs, pl: out.get("profit-loss:statement")!.kpis, salesProfitKpis: out.get("sales-profit")?.kpis ?? [...out.keys()].filter((k) => k.startsWith("sales-profit")) });
    dump("stock", { stock: out.get("stock")!.rows.filter((r) => String(r.sku ?? r.item ?? r.product ?? "").includes(tag) || Object.values(r).some((x) => String(x).includes(tag))), value: out.get("stock-value")!.rows, valueKpis: out.get("stock-value")!.kpis });

    // ledger: debits = credits
    const lb = await ledgerBalances(session, { from: null, to: null });
    const dr = lb.reduce((a, r) => a.plus(r.debit), new Decimal(0)), cr = lb.reduce((a, r) => a.plus(r.credit), new Decimal(0));
    expect(dr.minus(cr).abs().toNumber()).toBeLessThan(0.01);
    dump("ledger", lb.map((r) => `${r.key} ${r.closing.toFixed(2)}`).join(" | "));
    // the accounts reports built on it: trial balance and Balance Sheet balance, every entry posts balanced to a known
    // ledger, and each payment account's statement closes at its ledger balance
    expect((await trialBalance(session, {})).difference).toBe("0.00");
    expect((await balanceSheet(session, today)).difference).toBe("0.00");
    await expectBooks(db, [bid]);
    for (const a of await db.execute<{ id: number }>(sql`select id::int from payment_accounts where business_id = ${bid} and deleted_at is null`)) {
      const st = await paymentAccountStatement(session, Number(a.id));
      expect(Number(st.closing), `account ${a.id}`).toBeCloseTo(Number(lb.find((r) => r.key === `account:${a.id}`)?.closing ?? 0), 2);
    }

    // receivables / payables
    const docs = await db.execute<{ id: number; type: string; status: string; g: string; p: string; ps: string }>(sql`select id::int, type, status, grand_total::text g, paid_total::text p, payment_status ps from documents where contact_id in (${cust!.id}, ${sup!.id}) order by id`);
    dump("docs", docs);

    // sync: rebuilding derived figures the way the PC does changes nothing
    const pg = postgres(url!, { prepare: false, max: 1 });
    const snap = () => db.execute<{ id: number; p: string; s: string }>(sql`select id::int, paid_total::text p, payment_status s from documents where business_id = ${bid} order by id`);
    const lv = () => db.execute<{ q: string }>(sql`select coalesce(sum(qty_on_hand), 0)::text q from stock_levels where variation_id = ${V}`);
    const before = [await snap(), await lv()];
    const pubs = (await db.execute<{ id: string }>(sql`select id::text from documents where business_id = ${bid}`)).map((r) => r.id);
    await pg.begin((t) => rebuildDerived(t, bid, [[String(V), String(L)]], pubs));
    await pg.end();
    expect([await snap(), await lv()]).toEqual(before);
    await client.end();
  });
});
