import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { receiveStock, type Tx } from "../src/lib/services/stock";
import { addLine, createJobs, createJobsSchema, deliver, deliverSchema, lineInSchema } from "../src/lib/services/repair";
import { saveSaleTx, saleSchema, cancelSaleTx } from "../src/lib/services/sale-post";
import { mergeSalesTx } from "../src/lib/services/sale-merge-post";
import { createSaleReturnTx, saleReturnSchema, cancelReturnTx } from "../src/lib/services/return-post";
import { saveRule, ruleSchema, stopRule, commissionSummary, listCommissionEntries, payCommission, payoutSchema, pendingFor, commissionFor, recalculateCommissions, recalcSchema, paidShare, commissionStatement } from "../src/lib/services/commissions";
import { refreshPaid } from "../src/lib/services/documents";
import { hasSignature } from "../src/lib/services/attachments";
import { latestSignatures } from "../src/lib/signatures";

// reads (summary, entries) call getDb(): point it at the test's own rolled-back transaction
const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
// the sales list takes only a session made by getSession(); this one is made here
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<object>()), assertServerSession: () => {} }));

/** Staff commissions (modules/commissions.md) + on-screen signatures, against TEST_DATABASE_URL in rolled-back transactions. */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
process.env.DB_CRED_KEY ??= Buffer.from(Array.from({ length: 32 }, (_, i) => i + 7)).toString("base64");

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { h.tx = tx; await fn(tx); await expectContactBooks(tx);
    throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

async function fixture(tx: Tx, repair: Record<string, unknown> = {}) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = business.id;
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const L = Number(loc!.id);
  const [usr] = await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`);
  const U = Number(usr!.id);
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, U) }))!;
  const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
  const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
  const session = {
    user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L },
    business: { ...business, enabledModules: { ...(business.enabledModules ?? {}), repair: true, rental: true, commissions: true }, settings: { ...(business.settings ?? {}), repair: { warrantyDays: 30, overrunPct: 1000, ...repair } } },
    permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => k !== "repair.view_assigned_only")), denied: new Set<string>(), locationIds: [L],
  } as unknown as Session;
  const tag = Math.floor(Math.random() * 1e8);
  const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', ${"T-Comm " + tag}, '9000066666') returning id`);
  const C = Number(cust!.id);
  const product = async (name: string, price: number) => {
    const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id) values (${bid}, ${name}, ${name + tag}, ${unit!.id}) returning id`);
    const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc, sell_price_exc) values (${bid}, ${p!.id}, ${name + tag}, ${price}, ${price}) returning id`);
    return { productId: Number(p!.id), variationId: Number(v!.id) };
  };
  const receive = async (pr: { productId: number; variationId: number }, qty: number, cost: number) => {
    const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"r" + Math.random()}, ${bid}, ${L}, 'purchase', 'received', now(), ${U}) returning id`);
    const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${pr.productId}, ${pr.variationId}, ${qty}) returning id`);
    await receiveStock(tx, { businessId: bid, locationId: L, variationId: pr.variationId, productId: pr.productId, documentId: Number(d!.id), documentLineId: Number(l!.id), movedAt: new Date(), createdBy: U, type: "purchase", qty, unitCost: cost });
  };
  /** Σ entries per source document (all rules) */
  const earned = async (docId: number) => Number((await tx.execute<{ v: string }>(sql`select coalesce(sum(amount), 0)::text v from commission_entries where source_id = ${docId} and source_type = 'document'`))[0]!.v);
  const entries = async (docId: number) => tx.execute<{ amount: string; basis: string; base_amount: string; user_id: number }>(sql`select amount::text, basis, base_amount::text, user_id::int from commission_entries where source_id = ${docId} order by id`);
  /** a repair job with one part (sold 300, cost 120) and labour 200, delivered by the technician U */
  const deliveredJob = async () => {
    const screen = await product("T-CScreen", 300);
    await receive(screen, 2, 120);
    const { ids: [id] } = await createJobs(tx, session, createJobsSchema.parse({ contactId: C, technicianId: U, devices: [{ brand: "Acme", model: "C1", problems: ["Display"] }] }));
    await addLine(tx, session, lineInSchema.parse({ jobId: id, kind: "part", variationId: screen.variationId, quantity: 1 }));
    await addLine(tx, session, lineInSchema.parse({ jobId: id, kind: "labour", description: "Fitting", unitPrice: 200 }));
    const out = await deliver(tx, session, deliverSchema.parse({ jobId: id, payments: [{ paymentMethodId: Number(cash!.id), accountId: null, amount: 500 }] }));
    return { jobId: id!, billId: out.bill!.id };
  };
  return { bid, L, C, U, session, cash: Number(cash!.id), product, receive, earned, entries, deliveredJob };
}

run("staff commissions", () => {
  it("repair labour basis: the technician earns on the labour lines at delivery; cancelling the bill reverses it", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      await saveRule(tx, f.session, ruleSchema.parse({ userId: f.U, module: "repair", basis: "labour", rateType: "percentage", rate: 10 }));
      const { billId } = await f.deliveredJob();
      const e = await f.entries(billId);
      expect(e).toHaveLength(1);
      expect(e[0]).toMatchObject({ basis: "labour", user_id: f.U });
      expect(Number(e[0]!.base_amount)).toBe(200);
      expect(Number(e[0]!.amount)).toBe(20);
      // a second sync changes nothing (idempotent)
      const { syncDocumentCommissions } = await import("../src/lib/services/commissions");
      expect((await syncDocumentCommissions(tx, f.session, billId)).changed).toBe(0);
      await cancelSaleTx(tx, f.session, billId, "test");
      expect(await f.entries(billId)).toHaveLength(2);
      expect(await f.earned(billId)).toBe(0);
      const sum = await commissionSummary(f.session, { userId: f.U });
      const me = sum.rows.find((r) => r.userId === f.U)!;
      expect(Number(me.reversed)).toBeGreaterThanOrEqual(20);
    });
  });

  it("repair profit basis: bill minus the part's FIFO cost", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      await saveRule(tx, f.session, ruleSchema.parse({ userId: f.U, module: "repair", basis: "profit", rateType: "percentage", rate: 10 }));
      const { billId } = await f.deliveredJob();
      // 300 + 200 = 500 before tax, the screen cost 120 → profit 380 → 38
      expect(await f.earned(billId)).toBe(38);
      const list = await listCommissionEntries(f.session, { userId: f.U, page: 1, pageSize: 10 });
      expect(list.rows[0]).toMatchObject({ sourceId: billId, basis: "profit" });
      expect(list.rows[0]!.jobId).not.toBeNull();
    });
  });

  it("a sale earns for the biller; a return lowers it, cancelling the return restores it; rules in force at billing are used", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const item = await f.product("T-CItem", 100);
      await f.receive(item, 10, 60);
      const rule = await saveRule(tx, f.session, ruleSchema.parse({ userId: f.U, module: "sale", basis: "order_total", rateType: "percentage", rate: 5 }));
      // no commission on a repair rule for a sale, and a fixed repair rule does not touch sales
      await saveRule(tx, f.session, ruleSchema.parse({ userId: f.U, module: "repair", basis: "bill_total", rateType: "fixed", rate: 50 }));
      const sale = await saveSaleTx(tx, f.session, saleSchema.parse({ status: "final", subType: "invoice", contactId: f.C, locationId: f.L,
        lines: [{ variationId: item.variationId, quantity: 4, unitPrice: 100 }], payments: [{ paymentMethodId: f.cash, accountId: null, amount: 400 }] }));
      expect(await f.earned(sale.id)).toBe(20);
      const [line] = await tx.execute<{ id: number }>(sql`select id::int from document_lines where document_id = ${sale.id}`);
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()); // the shop's day, as the reports read it (not UTC)
      const ret = await createSaleReturnTx(tx, f.session, saleReturnSchema.parse({ saleId: sale.id, docDate: today, lines: [{ lineId: line!.id, quantity: 1 }] }));
      expect(await f.earned(sale.id)).toBe(15);
      // the rule is stopped now; cancelling the return still restores what the bill earned under it
      await stopRule(tx, f.session, rule.id);
      await cancelReturnTx(tx, f.session, ret.id, "sale_return", "test");
      expect(await f.earned(sale.id)).toBe(20);
      // a sale made after the rule stopped earns nothing
      const later = await saveSaleTx(tx, f.session, saleSchema.parse({ status: "final", subType: "invoice", contactId: f.C, locationId: f.L,
        lines: [{ variationId: item.variationId, quantity: 1, unitPrice: 100 }], payments: [{ paymentMethodId: f.cash, accountId: null, amount: 100 }] }));
      expect(await f.earned(later.id)).toBe(0);
    });
  });

  it("merging bills keeps each bill's commission with whoever made it; cancelling the merged bill reverses all", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const item = await f.product("T-CMerge", 100);
      await f.receive(item, 20, 60);
      const [other] = await tx.execute<{ id: number }>(sql`insert into users (business_id, auth_user_id, username, first_name)
        values (${f.bid}, gen_random_uuid(), ${"t-merge-" + Math.floor(Math.random() * 1e8)}, 'Second') returning id::int`);
      const U2 = Number(other!.id);
      const s2 = { ...f.session, user: { ...f.session.user, id: U2 } } as Session;
      await saveRule(tx, f.session, ruleSchema.parse({ userId: f.U, module: "sale", basis: "order_total", rateType: "percentage", rate: 5 }));
      await saveRule(tx, f.session, ruleSchema.parse({ userId: U2, module: "sale", basis: "order_total", rateType: "percentage", rate: 10 }));
      const bill = (sess: Session, qty: number) => saveSaleTx(tx, sess, saleSchema.parse({ status: "final", subType: "invoice", contactId: f.C, locationId: f.L,
        lines: [{ variationId: item.variationId, quantity: qty, unitPrice: 100 }] }));
      const a = await bill(f.session, 4); // U: 5% of 400 = 20
      const b = await bill(s2, 2); // U2: 10% of 200 = 20
      expect(await f.earned(a.id)).toBe(20);
      expect(await f.earned(b.id)).toBe(20);
      await mergeSalesTx(tx, f.session, a.id, [b.id], true);
      // the kept bill now holds 600 of goods, but U still earns on their own 400 and U2 keeps theirs
      expect(await f.earned(a.id)).toBe(20);
      expect(await f.earned(b.id)).toBe(20);
      const byUser = async (u: number) => Number((await tx.execute<{ v: string }>(sql`select coalesce(sum(amount), 0)::text v from commission_entries where user_id = ${u} and source_id in (${a.id}, ${b.id})`))[0]!.v);
      expect(await byUser(f.U)).toBe(20);
      expect(await byUser(U2)).toBe(20);
      // the merged bill is cancelled: both makers' commission goes
      await cancelSaleTx(tx, f.session, a.id, "test");
      expect(await f.earned(a.id)).toBe(0);
      expect(await f.earned(b.id)).toBe(0);
    });
  });

  it("payout: an expense paid now; never more than pending", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      await saveRule(tx, f.session, ruleSchema.parse({ userId: f.U, module: "repair", basis: "labour", rateType: "fixed", rate: 75 }));
      const before = await pendingFor(tx, f.bid, f.U);
      await f.deliveredJob();
      const pending = await pendingFor(tx, f.bid, f.U);
      expect(pending.minus(before).toNumber()).toBe(75);
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()); // the shop's day, as the reports read it (not UTC)
      await expect(payCommission(tx, f.session, payoutSchema.parse({ userId: f.U, amount: pending.plus(1).toNumber(), paidOn: today, locationId: f.L, paymentMethodId: f.cash }))).rejects.toThrow(/pending/);
      const p = await payCommission(tx, f.session, payoutSchema.parse({ userId: f.U, amount: pending.toNumber(), paidOn: today, locationId: f.L, paymentMethodId: f.cash }));
      const [exp] = await tx.execute<{ type: string; status: string; grand_total: string; payment_status: string; cat: string }>(sql`select d.type, d.status, d.grand_total::text, d.payment_status, c.name as cat from documents d join expense_categories c on c.id = d.expense_category_id where d.id = ${p.expenseId}`);
      expect(exp).toMatchObject({ type: "expense", status: "final", payment_status: "paid", cat: "Staff commission" });
      expect((await pendingFor(tx, f.bid, f.U)).toNumber()).toBe(0);
      // a cancelled payout expense stops counting
      await tx.execute(sql`update documents set status = 'cancelled' where id = ${p.expenseId}`);
      expect((await pendingFor(tx, f.bid, f.U)).toNumber()).toBe(pending.toNumber());
    });
  });

  it("rule shape: bases per module, percentage ≤ 100, fixed per bill", () => {
    expect(ruleSchema.safeParse({ userId: 1, module: "sale", basis: "labour", rate: 5 }).success).toBe(false);
    expect(ruleSchema.safeParse({ userId: 1, module: "repair", basis: "labour", rate: 150 }).success).toBe(false);
    expect(ruleSchema.safeParse({ userId: 1, module: "repair", basis: "labour", rateType: "fixed", rate: 150 }).success).toBe(true);
    const D = (v: number) => new Decimal(v);
    expect(commissionFor({ rateType: "fixed", rate: "50" }, D(0)).toNumber()).toBe(0);
    expect(commissionFor({ rateType: "fixed", rate: "50" }, D(10)).toNumber()).toBe(50);
    expect(commissionFor({ rateType: "percentage", rate: "2.5" }, D(1000)).toNumber()).toBe(25);
  });
});

run("staff commissions — agents, when paid, recalculate", () => {
  /** money in against a sale, the way the payment sheet records it */
  const addSalePaymentTx = async (tx: Tx, session: Session, docId: number, methodId: number, amount: number) => {
    const [d] = await tx.execute<{ location_id: number; contact_id: number }>(sql`select location_id::int, contact_id::int from documents where id = ${docId}`);
    const [p] = await tx.execute<{ id: number }>(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by)
      values (${session.business!.id}, ${d!.location_id}, ${d!.contact_id}, 'in', ${methodId}, ${amount}, now(), ${session.user.id}) returning id::int`);
    await tx.execute(sql`insert into payment_allocations (payment_id, document_id, amount) values (${p!.id}, ${docId}, ${amount})`);
    await refreshPaid(tx, docId);
  };
  /** a second staff member, optionally flagged as a commission agent */
  const staff = async (tx: Tx, bid: number, agent = false) => {
    const [u] = await tx.execute<{ id: number }>(sql`insert into users (business_id, auth_user_id, username, first_name, is_commission_agent)
      values (${bid}, gen_random_uuid(), ${"t-agent-" + Math.floor(Math.random() * 1e8)}, 'Agent', ${agent}) returning id::int`);
    return Number(u!.id);
  };
  const withMode = (s: Session, agentMode: string) => ({ ...s, business: { ...s.business!, settings: { ...(s.business!.settings ?? {}), commissions: { agentMode } } } }) as Session;

  it("a sales agent picked on the bill earns instead of the biller; only agents in 'dedicated agents' mode", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const item = await f.product("T-CAgent", 100);
      await f.receive(item, 10, 60);
      const A = await staff(tx, f.bid, true), plain = await staff(tx, f.bid, false);
      await saveRule(tx, f.session, ruleSchema.parse({ userId: f.U, module: "sale", basis: "order_total", rateType: "percentage", rate: 5 }));
      await saveRule(tx, f.session, ruleSchema.parse({ userId: A, module: "sale", basis: "order_total", rateType: "percentage", rate: 10 }));
      const sess = withMode(f.session, "dedicated_agents");
      const sale = (s: Session, agent: number | null) => saveSaleTx(tx, s, saleSchema.parse({ status: "final", subType: "invoice", contactId: f.C, locationId: f.L, commissionAgentId: agent,
        lines: [{ variationId: item.variationId, quantity: 2, unitPrice: 100 }], payments: [{ paymentMethodId: f.cash, accountId: null, amount: 200 }] }));
      const a = await sale(sess, A);
      const e = await f.entries(a.id);
      expect(e).toHaveLength(1);
      expect(e[0]).toMatchObject({ user_id: A });
      expect(await f.earned(a.id)).toBe(20); // the agent's 10%, not the biller's 5%
      // not an agent → refused in dedicated mode, fine in "any staff" mode
      await expect(sale(sess, plain)).rejects.toThrow(/agent/);
      const b = await sale(withMode(f.session, "selected_user"), plain);
      expect(await f.earned(b.id)).toBe(0); // the picked person has no rule
      // the business pays the biller: a stale agent id is ignored
      const c = await sale(withMode(f.session, "logged_in_user"), A);
      expect((await f.entries(c.id))[0]).toMatchObject({ user_id: f.U });
      expect(await f.earned(c.id)).toBe(10);
    });
  });

  it("Sales by agent: bills, returns, cost and profit per agent; no profit without the permission; the list filters by agent", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const { SALES_REPORTS } = await import("../src/lib/services/reports/sales"), { listSales } = await import("../src/lib/services/sales");
      const report = (sl: string) => SALES_REPORTS.find((r) => r.slug === sl)!;
      const item = await f.product("T-CRep", 100); await f.receive(item, 20, 60);
      const A = await staff(tx, f.bid, true), B = await staff(tx, f.bid, true), sess = withMode(f.session, "dedicated_agents");
      await saveRule(tx, f.session, ruleSchema.parse({ userId: A, module: "sale", basis: "order_total", rateType: "percentage", rate: 10 }));
      const sale = (agent: number | null, qty: number) => saveSaleTx(tx, sess, saleSchema.parse({ status: "final", subType: "invoice", contactId: f.C, locationId: f.L, commissionAgentId: agent,
        lines: [{ variationId: item.variationId, quantity: qty, unitPrice: 100 }], payments: [{ paymentMethodId: f.cash, accountId: null, amount: qty * 100 }] }));
      const a = await sale(A, 3); await sale(A, 1); await sale(B, 2); await sale(null, 1);
      const [l] = await tx.execute<{ id: number }>(sql`select id from document_lines where document_id = ${a.id}`);
      await createSaleReturnTx(tx, sess, saleReturnSchema.parse({ saleId: a.id, docDate: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }), lines: [{ lineId: Number(l!.id), quantity: 1 }] }));
      const filters = (params: Record<string, string>, view = "agents") => ({ from: "", to: "", range: "all", locationId: null, params, tz: "Asia/Kolkata", sort: "", view, q: "" }) as never;
      const num = (r: Record<string, unknown>) => Object.fromEntries(["invoices", "sales", "returns", "net", "cogs", "profit"].map((k) => [k, Number(r[k])]));
      const one = await report("sales-agents").run!(sess, filters({ agent: String(A) }));
      expect(one.rows).toHaveLength(1); expect(num(one.rows[0]!)).toEqual({ invoices: 2, sales: 400, returns: 100, net: 300, cogs: 180, profit: 120 });
      expect(Number(one.rows[0]!.commission)).toBe(await f.earned(a.id) + 10);
      const all = await report("sales-agents").run!(sess, filters({})); expect(all.rows.some((r) => r.name === "No agent")).toBe(true); expect(all.rows.length).toBeGreaterThanOrEqual(3);
      const bills = await report("sales-agents").run!(sess, filters({ agent: String(A) }, "bills")); expect(bills.rows).toHaveLength(3); expect(bills.rows.reduce((t, r) => t + Number(r.profit), 0)).toBe(120);
      const clerk = { ...sess, permissions: new Set([...sess.permissions].filter((p) => p !== "report.profit_loss" && p !== "commissions.view_all")) } as Session;
      const less = await report("sales-agents").run!(clerk, filters({ agent: String(A) })); expect(JSON.stringify(less)).not.toMatch(/"(cogs|profit|revenue|commission)"/);
      // the other sales reports group and filter by agent
      const grouped = await report("sales-items").run!(sess, filters({ groupBy: "agent" })); expect(grouped.rows.some((r) => r.name === "No agent")).toBe(true);
      expect((await report("sales").run!(sess, filters({ agent: String(B) }))).rows).toHaveLength(1);
      expect((await listSales(sess, { agent: A } as never)).rows).toHaveLength(2);
    });
  });

  it("an order keeps its agent, and bills to them only while they can still be picked", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx), { agentOrNull } = await import("../src/lib/services/commissions");
      const A = await staff(tx, f.bid, true), plain = await staff(tx, f.bid, false), b = (m: string) => withMode(f.session, m).business!;
      expect([await agentOrNull(tx, b("dedicated_agents"), A), await agentOrNull(tx, b("dedicated_agents"), plain), await agentOrNull(tx, b("selected_user"), plain), await agentOrNull(tx, b("logged_in_user"), A)]).toEqual([A, null, plain, null]);
      await tx.execute(sql`update users set is_active = false where id = ${A}`); expect(await agentOrNull(tx, b("selected_user"), A)).toBeNull();
    });
  });

  it("'when paid' earns as the money comes in: nothing on credit, part on a part payment, all when paid", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      // payments load the business from the DB (not the session): switch the module on there
      await tx.execute(sql`update businesses set enabled_modules = coalesce(enabled_modules, '{}'::jsonb) || '{"commissions": true}'::jsonb where id = ${f.bid}`);
      const item = await f.product("T-CPaid", 100);
      await f.receive(item, 10, 60);
      await saveRule(tx, f.session, ruleSchema.parse({ userId: f.U, module: "sale", basis: "order_paid", rateType: "percentage", rate: 10 }));
      const sale = await saveSaleTx(tx, f.session, saleSchema.parse({ status: "final", subType: "invoice", contactId: f.C, locationId: f.L,
        lines: [{ variationId: item.variationId, quantity: 4, unitPrice: 100 }] }));
      expect(await f.earned(sale.id)).toBe(0);
      await addSalePaymentTx(tx, f.session, sale.id, f.cash, 100);
      expect(await f.earned(sale.id)).toBe(10); // a quarter paid → 10% of 100
      await addSalePaymentTx(tx, f.session, sale.id, f.cash, 300);
      expect(await f.earned(sale.id)).toBe(40);
      const notes = (await tx.execute<{ note: string | null }>(sql`select note from commission_entries where source_id = ${sale.id} order by id`)).map((r) => r.note);
      expect(notes).toEqual(["Payment received", "Payment received"]);
      // pure share: a return that clears an unpaid bill is not money in
      expect(paidShare(1000, 200, 200).toNumber()).toBe(0);
      expect(paidShare(1000, 500, 0).toNumber()).toBe(0.5);
      expect(paidShare(1000, 1200, 200).toNumber()).toBe(1);
    });
  });

  it("recalculate period: bills made before a rule existed take today's rule; a second run changes nothing", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const item = await f.product("T-CRecalc", 100);
      await f.receive(item, 10, 60);
      const sale = await saveSaleTx(tx, f.session, saleSchema.parse({ status: "final", subType: "invoice", contactId: f.C, locationId: f.L,
        lines: [{ variationId: item.variationId, quantity: 3, unitPrice: 100 }], payments: [{ paymentMethodId: f.cash, accountId: null, amount: 300 }] }));
      await saveRule(tx, f.session, ruleSchema.parse({ userId: f.U, module: "sale", basis: "order_total", rateType: "percentage", rate: 5 }));
      const { syncDocumentCommissions } = await import("../src/lib/services/commissions");
      expect((await syncDocumentCommissions(tx, f.session, sale.id)).changed).toBe(0); // normal sync: no backfill
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
      const r = await recalculateCommissions(tx, f.session, recalcSchema.parse({ from: today, to: today }));
      expect(r.bills).toBeGreaterThanOrEqual(1);
      expect(await f.earned(sale.id)).toBe(15);
      expect((await f.entries(sale.id))[0]).toMatchObject({ user_id: f.U });
      expect((await recalculateCommissions(tx, f.session, recalcSchema.parse({ from: today, to: today }))).entries).toBe(0);
      // the backfilled rule keeps counting: a return lowers it instead of wiping it out
      const [line] = await tx.execute<{ id: number }>(sql`select id::int from document_lines where document_id = ${sale.id}`);
      await createSaleReturnTx(tx, f.session, saleReturnSchema.parse({ saleId: sale.id, docDate: today, lines: [{ lineId: line!.id, quantity: 1 }] }));
      expect(await f.earned(sale.id)).toBe(10);
      expect(recalcSchema.safeParse({ from: today, to: "2000-01-01" }).success).toBe(false);
      // the statement adds up
      const st = (await commissionStatement(f.session, { userId: f.U, from: today, to: today }))!;
      expect(Number(st.closing)).toBeCloseTo(Number(st.opening) + Number(st.earned) - Number(st.reversed) - Number(st.paid), 2);
    });
  });
});

run("signatures", () => {
  it("delivery needs the customer's signature when Settings › Repair asks for it", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, { signatureAtDelivery: true });
      const { ids: [id] } = await createJobs(tx, f.session, createJobsSchema.parse({ contactId: f.C, devices: [{ brand: "Acme", model: "S1" }] }));
      await expect(deliver(tx, f.session, deliverSchema.parse({ jobId: id }))).rejects.toThrow(/sign/);
      // an intake signature is not the delivery one
      await tx.insert(schema.attachments).values({ businessId: f.bid, entity: "repair_job", entityId: id!, kind: "signature", storageKey: "t/intake", fileName: "signature-intake.png", contentType: "image/png", size: 10 });
      expect(await hasSignature(tx, f.bid, "repair_job", id!, "delivery")).toBe(false);
      await tx.insert(schema.attachments).values({ businessId: f.bid, entity: "repair_job", entityId: id!, kind: "signature", storageKey: "t/delivery", fileName: "signature-delivery.png", contentType: "image/png", size: 10 });
      expect(await hasSignature(tx, f.bid, "repair_job", id!, "delivery")).toBe(true);
      expect((await deliver(tx, f.session, deliverSchema.parse({ jobId: id }))).status).toBe("delivered");
    });
  });

  it("latestSignatures keeps the newest signature per moment and ignores photos", () => {
    const a = (id: number, kind: string, fileName: string) => ({ id, kind, fileName, contentType: "image/png", size: 1, url: `u${id}`, createdAt: "" });
    const got = latestSignatures([a(1, "signature", "signature-intake.png"), a(2, "photo", "x.png"), a(3, "signature", "signature-intake.png"), a(4, "signature", "signature-handover.png")]);
    expect(got.intake?.id).toBe(3);
    expect(got.handover?.id).toBe(4);
    expect(got.delivery).toBeUndefined();
  });
});
