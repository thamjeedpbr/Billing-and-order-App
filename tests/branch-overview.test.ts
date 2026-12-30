import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import { ulid } from "ulid";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { ReportFilters } from "../src/lib/reports/types";
import { branchAccessOf, withBranchAccess } from "../src/lib/auth/branch-access";

/** All branches (services/branches.ts): each branch's own figures, the "no branch" line, and who may open it. */
const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
import { branchOverview, seesBranchOverview } from "../src/lib/services/branches";
import { getReport } from "../src/lib/reports/registry";
import { canSee, readFilters, reportFor, runReport } from "../src/lib/reports/run";

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

describe("Branches they can open (user form)", () => {
  const other = { key: "sale.delete", effect: "deny" };
  it("round-trips and keeps every other override", () => {
    for (const c of ["role", "all", "main", "ticked"] as const) {
      const o = withBranchAccess([other, { key: "location.access_all", effect: "deny" }], c);
      expect(branchAccessOf(o)).toBe(c);
      expect(o).toContainEqual(other);
    }
  });
  it("leaves the overrides alone when the choice was not changed", () => {
    const o = [other, { key: "location.access_all", effect: "allow" }];
    expect(withBranchAccess(o, null)).toBe(o);
    expect(withBranchAccess(o, "nonsense")).toBe(o);
  });
  it("ticked only also closes reports over every branch", () => {
    expect(withBranchAccess([], "ticked")).toContainEqual({ key: "report.view_all_locations", effect: "deny" });
  });
});

run("branchOverview against the database", () => {
  it("splits sales, repairs, payments, dues and profit by branch and adds up to the business", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id;
        const one = async (q: ReturnType<typeof sql>) => Number((await tx.execute<{ id: number }>(q))[0]!.id);
        const user = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const A = await one(sql`insert into locations (business_id, name) values (${bid}, 'T-Branch A') returning id`);
        const B = await one(sql`insert into locations (business_id, name) values (${bid}, 'T-Branch B') returning id`);
        const contact = await one(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', 'T-Customer', '9000000001') returning id`);
        const [m] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} order by id limit 1`);
        // a day no seeded row falls on
        const day = "2001-02-03", at = sql`${`${day} 12:00:00+00`}::timestamptz`;
        const doc = (type: string, loc: number | null, total: number, paid = 0, sub: string | null = null) => one(sql`insert into documents (public_id, business_id, type, sub_type, status, doc_date, created_by, location_id, contact_id, subtotal, shipping_charges, grand_total, paid_total)
          values (${ulid()}, ${bid}, ${type}, ${sub}, 'final', ${at}, ${user.id}, ${loc}, ${contact}, 0, ${type === "expense" ? 0 : total}, ${total}, ${paid}) returning id`);
        await doc("sale", A, 1000, 600); await doc("sale", A, 500, 500, "repair"); await doc("sale_return", A, 100);
        await doc("sale", B, 300);
        await doc("expense", A, 200); await doc("expense", null, 50);
        const pay = (loc: number | null, amount: number, x: { dir?: string; change?: boolean; refund?: boolean; transfer?: string; ledger?: string } = {}) =>
          tx.execute(sql`insert into payments (business_id, location_id, direction, payment_method_id, amount, paid_at, is_change_return, is_refund, transfer_id, ledger_key, created_by)
            values (${bid}, ${loc}, ${x.dir ?? "in"}, ${m!.id}, ${amount}, ${at}, ${x.change ?? false}, ${x.refund ?? false}, ${x.transfer ?? null}, ${x.ledger ?? null}, ${user.id})`);
        await pay(A, 1200); await pay(A, 100, { dir: "out", change: true }); await pay(A, 40, { dir: "out", refund: true });
        await pay(A, 999, { transfer: "T1" }); await pay(A, 5000, { ledger: "ledger:1" }); await pay(A, 200, { dir: "out" }); // moved money, capital, an expense: not collected
        await pay(null, 70);
        const job = (loc: number, status: string, x: { internal?: boolean; delivered?: boolean; late?: boolean } = {}) =>
          tx.execute(sql`insert into repair_jobs (business_id, location_id, job_no, contact_id, status, is_internal, created_at, delivered_at, promised_at, public_token, created_by)
            values (${bid}, ${loc}, ${`T-${ulid()}`}, ${contact}, ${status}, ${x.internal ?? false}, ${at}, ${x.delivered ? at : null}, ${x.late ? at : null}, ${ulid()}, ${user.id})`);
        await job(A, "received", { late: true }); await job(A, "ready", { late: true }); await job(A, "delivered", { delivered: true }); await job(A, "received", { internal: true });
        await job(B, "waiting_parts");

        const all = new Set(PERMISSIONS.map((p) => p.key));
        const boss = { user, business: { ...business, enabledModules: { ...(business.enabledModules as object), repair: true } }, permissions: all, denied: new Set<string>(), locationIds: [] } as unknown as Session;
        const f: ReportFilters = { from: day, to: day, range: "custom", locationId: null, params: {}, tz: "UTC", sort: "", view: "", q: "" };
        const o = await branchOverview(boss, f);
        const a = o.branches.find((x) => x.id === A)!, b = o.branches.find((x) => x.id === B)!, none = o.branches.find((x) => x.id === null)!;

        expect(a.sales).toEqual({ net: "1400.00", bills: 2, returns: "100.00" });
        expect(b.sales).toEqual({ net: "300.00", bills: 1, returns: "0.00" });
        expect(a.due).toBe("400.00"); expect(b.due).toBe("300.00");
        expect(a.collected!.total).toBe("1060.00"); // 1200 − 100 change − 40 refund
        expect(b.collected!.total).toBe("0.00"); expect(none.collected!.total).toBe("70.00");
        expect(a.repairs).toEqual({ received: 3, delivered: 1, inShop: 2, overdue: 1, byStatus: { received: 1, ready: 1, delivered: 1 } });
        expect(b.repairs).toMatchObject({ received: 1, inShop: 1, byStatus: { waiting_parts: 1 } });
        expect(a.profit).toEqual({ income: "1400.00", gross: "1400.00", costs: "200.00", net: "1200.00" });
        expect(b.profit!.net).toBe("300.00");
        expect(none.profit).toEqual({ income: "0.00", gross: "0.00", costs: "50.00", net: "-50.00" });
        // the lines add up to the business
        const sum = (g: (x: (typeof o.branches)[number]) => string | undefined) => o.branches.reduce((t, x) => t + Number(g(x) ?? 0), 0);
        expect(sum((x) => x.profit?.net)).toBeCloseTo(Number(o.total.profit!.net), 2);
        expect(sum((x) => x.sales?.net)).toBeCloseTo(Number(o.total.sales!.net), 2);
        expect(sum((x) => x.collected?.total)).toBeCloseTo(Number(o.total.collected!.total), 2);

        // figures need their own permission
        const without = (...k: string[]) => ({ ...boss, permissions: new Set([...all].filter((x) => !k.includes(x))), locationIds: [A] }) as unknown as Session;
        expect(seesBranchOverview(without("location.overview"))).toBe(false);
        await expect(branchOverview(without("location.overview"), f)).rejects.toThrow(/location.overview/);
        // given branch A only: one line, totals of that branch, no "no branch" line — even with reports over all locations
        const some = await branchOverview(without("location.access_all"), f);
        expect(some.branches.map((x) => x.id)).toEqual([A]);
        expect(some.total).toMatchObject({ sales: a.sales, due: a.due, collected: a.collected, repairs: a.repairs, profit: a.profit });
        expect(seesBranchOverview({ ...without("location.access_all"), locationIds: [] } as unknown as Session)).toBe(false);
        const noProfit = await branchOverview(without("report.profit_loss"), f);
        expect(noProfit.show.profit).toBe(false);
        expect(noProfit.branches.every((x) => x.profit === undefined) && noProfit.total.profit === undefined).toBe(true);

        // ── the tabs (services/reports/branches.ts) ──
        await tx.execute(sql`insert into documents (public_id, business_id, type, sub_type, status, doc_date, created_by, location_id, contact_id, subtotal, grand_total, paid_total) values (${ulid()}, ${bid}, 'purchase', 'used_buy', 'received', ${at}, ${user.id}, ${A}, ${contact}, 700, 700, 200)`);
        await tx.execute(sql`insert into documents (public_id, business_id, type, status, doc_date, created_by, location_id, contact_id, subtotal, grand_total, paid_total) values (${ulid()}, ${bid}, 'purchase', 'received', ${at}, ${user.id}, ${B}, ${contact}, 80, 80, 80), (${ulid()}, ${bid}, 'purchase', 'ordered', ${at}, ${user.id}, ${B}, ${contact}, 999, 999, 0)`);
        await doc("sale", B, 450, 0, "rental");
        const def = getReport("branches")!;
        const rich = { ...boss, business: { ...boss.business!, enabledModules: { ...(business.enabledModules as object), repair: true, used_devices: true, rental: true } } } as unknown as Session;
        const at6 = { ...rich, permissions: new Set([...all].filter((x) => x !== "location.access_all")), locationIds: [A] } as unknown as Session;
        const tab = async (s: Session, view: string, x: Record<string, string> = {}) => runReport(s, def, readFilters(s, def, { from: day, to: day, view, ...x }, await def.params!(s)));
        const row = (r: Awaited<ReturnType<typeof tab>>, name: string) => r.rows.find((x) => x.branch === name)!;
        const views = (s: Session) => reportFor(s, def).views!.map((v) => v.value);
        expect(views(rich)).toEqual(["summary", "profit", "sales", "repairs", "rental", "staff", "payments", "purchases", "expenses", "stock", "used"]);
        for (const v of views(rich)) {
          // a user given branch A never gets another branch's line, on any tab, nor by asking for it in the address
          for (const x of [{}, { branch: String(B) }, { locationId: String(B) }] as Array<Record<string, string>>) {
            const r6 = await tab(at6, v, x), tables = [r6, ...(r6.sections ?? [])];
            expect(tables.flatMap((y) => y.columns).some((c) => c.key === `b${B}` || c.label === "T-Branch B" || c.key === "loose"), v).toBe(false);
            const names = tables.flatMap((y) => y.rows).flatMap((r) => (r.branch === undefined ? [] : [r.branch]));
            expect(names.every((n) => n === "T-Branch A"), `${v} ${JSON.stringify(x)}: ${names}`).toBe(true);
          }
          const whole = await tab(rich, v);
          const byBranch = [whole, ...(whole.sections ?? [])].find((x) => x.columns[0]!.key === "branch");
          if (byBranch) expect(byBranch.totals!.branch).toBe("All branches"); else expect(["profit", "staff"]).toContain(v);
        }
        expect(row(await tab(rich, "purchases"), "T-Branch A")).toMatchObject({ n: "1", total: "700.00", paid: "200.00", owe: "500.00" });
        expect(row(await tab(rich, "purchases"), "T-Branch B")).toMatchObject({ n: "1", total: "80.00", owe: "0.00" });
        expect(row(await tab(rich, "used"), "T-Branch A")).toMatchObject({ bought: "1", paid: "700.00", sold: "0" });
        expect(row(await tab(rich, "rental"), "T-Branch B")).toMatchObject({ income: "450.00" });
        const part = (r: Awaited<ReturnType<typeof tab>>, title: string, name: string) => r.sections!.find((x) => x.title === title)!.rows.find((x) => x.branch === name)!;
        expect(part(await tab(rich, "rental"), "Rentals and deposits", "T-Branch B")).toMatchObject({ bills: "1" });
        const exp = await tab(rich, "expenses");
        expect(row(exp, "T-Branch A").total).toBe("200.00"); expect(row(exp, "Not tied to a branch").total).toBe("50.00"); expect(exp.totals!.total).toBe("250.00");
        expect(row(await tab(rich, "repairs"), "T-Branch A")).toMatchObject({ received: "3", done: "1", pending: "2", overdue: "1", income: "500.00" });
        expect(part(await tab(rich, "repairs"), "Pending now, by status", "T-Branch A")).toMatchObject({ inshop: "2", s_received: "1", s_ready: "1" });
        const sales = await tab(rich, "sales");
        // the repair bill and the rental bill are under their own tabs: A 1000 − 100 back, B 300
        expect(row(sales, "T-Branch A")).toMatchObject({ sales: "900.00", share: "75.00" }); expect(sales.totals).toMatchObject({ sales: "1200.00" });
        const bills = sales.sections!.find((x) => x.title === "Bills and returns")!;
        expect(bills.rows.find((x) => x.branch === "T-Branch A")).toMatchObject({ bills: "1", returns: "100.00", avg: "1000.00" }); expect(bills.totals).toMatchObject({ bills: "2", avg: "650.00" });
        expect((await tab(at6, "sales")).totals).toMatchObject({ branch: "Total of my branches", sales: "900.00" });
        const mod = Object.fromEntries((await tab(rich, "summary")).rows.map((r) => [r.module, r.got]));
        expect(mod).toMatchObject({ Sales: "1200.00", "Repair income": "500.00", "Rental income": "450.00", "Repairs completed": "1" });
        // the P&L column of a branch is that branch's own statement; "not tied" and "all" close the sum
        const pl = await tab(rich, "profit"), line = (n: string) => pl.rows.find((r) => r.line === n)!;
        const net2 = await branchOverview(rich, f, { only: ["profit"] });
        for (const x of net2.branches) if (x.id === A || x.id === B || x.id === null) expect(line("Net profit")[x.id === null ? "loose" : `b${x.id}`]).toBe(x.profit!.net);
        expect(line("Net profit").all).toBe(net2.total.profit!.net); expect(line("Total income").all).toBe(net2.total.profit!.income);
        for (const r of pl.rows.filter((x) => x._kind !== "pct" && x._kind !== "bar" && x.line !== "Profit target")) expect(pl.columns.filter((c) => /^b\d|^loose/.test(c.key)).reduce((a, c) => a + Number(r[c.key]), 0), String(r.line)).toBeCloseTo(Number(r.all), 2);
        // a line agrees with the module's own report run for that branch
        const own = async (slug: string, x: Record<string, string>) => { const d = getReport(slug)!; return runReport(rich, d, readFilters(rich, d, x, (await d.params?.(rich)) ?? [])); };
        for (const l of await tx.execute<{ id: number; name: string }>(sql`select id::int, name from locations where business_id = ${bid} and deleted_at is null and is_active`)) {
          const mine = row(await tab(rich, "stock"), l.name), s = await own("stock", { locationId: String(l.id) }), low = await own("low-stock", { locationId: String(l.id) });
          expect(Number(mine.value)).toBeCloseTo(s.rows.reduce((t, r) => t + Number(r.cost_value), 0), 2);
          expect(Number(mine.items)).toBe(s.rows.length); expect(Number(mine.low)).toBe(low.rows.length);
          const wide = { from: "2000-01-01", to: "2100-01-01" };
          const rp = await own("repair-profit", { ...wide, locationId: String(l.id) }), jobs = part(await tab(rich, "repairs", wide), "Labour and profit", l.name);
          expect(Number(jobs.profit)).toBeCloseTo(rp.rows.reduce((t, r) => t + Number(r.profit), 0), 1);
          const pu = await own("purchases", { ...wide, locationId: String(l.id) }), p = row(await tab(rich, "purchases", wide), l.name);
          expect(Number(p.total)).toBeCloseTo(pu.rows.reduce((t, r) => t + Number(r.grand_total), 0), 2);
        }
        // tabs follow the module and the permission of their figures
        const no = (k: string) => ({ ...rich, permissions: new Set([...all].filter((x) => x !== k)) }) as unknown as Session;
        expect(views(no("report.expenses"))).not.toContain("expenses"); expect(views(no("report.profit_loss"))).not.toContain("profit");
        expect(views({ ...rich, business: { ...rich.business!, enabledModules: {} } } as unknown as Session)).toEqual(["summary", "profit", "sales", "staff", "payments", "purchases", "expenses", "stock"]);
        expect((await tab(no("report.expenses"), "expenses")).columns.map((c) => c.key)).toContain("module"); // falls back to Combined
        expect((await tab(no("repair.view_part_cost"), "repairs")).sections!.flatMap((x) => x.columns.map((c) => c.key))).not.toContain("profit");
        expect(canSee(no("location.overview"), def)).toBe(false);
        expect(canSee({ ...at6, locationIds: [] } as unknown as Session, def)).toBe(false);

        // a deleted branch's figures move to the "no branch" line, never lost
        await tx.execute(sql`update locations set deleted_at = now() where id = ${B}`);
        const o2 = await branchOverview(boss, f);
        expect(o2.branches.find((x) => x.id === null)!.sales!.net).toBe("750.00"); // 300 + the rental bill
        expect(Number(o2.total.sales!.net)).toBe(Number(o.total.sales!.net) + 450);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  }, 60_000);
});
