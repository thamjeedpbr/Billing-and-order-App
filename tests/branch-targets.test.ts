import "../src/lib/env/load";
import { describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import { ulid } from "ulid";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { ReportFilters } from "../src/lib/reports/types";
import { addMonths, comparePeriod, monthTarget, periodTarget, targetPeriod, withTargets, type BranchTargets } from "../src/lib/branch-targets";

/** Branch targets (docs/modules/branches.md §Targets): which month has what target, who sets them, and what the report says is reached. */
const h = vi.hoisted(() => ({ tx: null as unknown, session: null as unknown }));
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), requirePermission: async () => h.session }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
import { saveTargetsTx, targetsFromForm, targetsToForm, thisMonth } from "../src/lib/services/branch-targets";
import { createSimple, updateSimple } from "../src/lib/crud/simple";
import { locations as locationsCfg } from "../src/lib/crud/configs";
import { getReport } from "../src/lib/reports/registry";
import { readFilters, runReport } from "../src/lib/reports/run";

const f = (from: string, to: string, range: ReportFilters["range"] = "custom") => ({ from, to, range });

describe("which target counts", () => {
  const t: BranchTargets = { from: { "2026-10": { sales: "3000" }, "2026-12": { sales: "6000" } }, only: { "2026-11": { sales: "9000" }, "2027-01": { sales: null } } };
  it("the usual one from its month on, a month's own over it, the first one before that", () => {
    expect(["2026-08", "2026-10", "2026-11", "2026-12", "2027-01", "2027-02"].map((m) => monthTarget(t, "sales", m))).toEqual(["3000", "3000", "9000", "6000", null, "6000"]);
    expect(monthTarget(t, "profit", "2026-12")).toBeNull(); expect(monthTarget({}, "sales", "2026-12")).toBeNull();
  });
  it("a new usual target leaves the months before it alone", () => {
    const n = withTargets(t, null, { sales: "7000" }, "2027-02");
    expect([monthTarget(n, "sales", "2026-12"), monthTarget(n, "sales", "2027-02")]).toEqual(["6000", "7000"]);
    expect(withTargets(t, null, { sales: "6000" }, "2027-02")).toEqual(t); // same again: nothing kept twice
    expect(withTargets(t, "2026-11", { sales: "3000" }, "2027-02").only).not.toHaveProperty("2026-11"); // back to the usual one
    // clearing it stops from this month on
    const c = withTargets(t, null, { sales: null }, "2027-02");
    expect([monthTarget(c, "sales", "2026-12"), monthTarget(c, "sales", "2027-03")]).toEqual(["6000", null]);
  });
});

describe("a report's dates", () => {
  const t: BranchTargets = { from: { "2026-01": { sales: "3100", repairs: "31" } } };
  const at = (x: ReturnType<typeof f>, today: string, m: "sales" | "repairs" = "sales") => { const r = periodTarget(t, m, targetPeriod(x, today)); return r && [r.target.toString(), r.due.toString()]; };
  it("this month: the whole month, and what is due by today", () => {
    expect(at(f("2026-12-01", "2026-12-10", "this_month"), "2026-12-10")).toEqual(["3100", "1000"]);
    expect(at(f("2026-12-01", "2026-12-10", "this_month"), "2026-12-10", "repairs")).toEqual(["31", "10"]);
  });
  it("part of a month by the day; a finished period is due in full; a year is its twelve months", () => {
    expect(at(f("2026-12-05", "2026-12-06"), "2026-12-29")).toEqual(["200", "200"]);
    expect(at(f("2026-11-01", "2026-11-30", "last_month"), "2026-12-29")).toEqual(["3100", "3100"]);
    expect(at(f("2026-04-01", "2026-12-31", "fy"), "2026-12-31")).toEqual(["37200", "27900"]);
  });
  it("no target when a month of the period has none", () => {
    expect(periodTarget({ from: t.from, only: { "2026-11": { sales: null } } }, "sales", targetPeriod(f("2026-10-01", "2026-12-31"), "2026-12-31"))).toBeNull();
    expect(targetPeriod(f("", ""), "2026-12-31")).toBeNull();
  });
  it("compares like with like", () => {
    expect(comparePeriod(f("2026-12-01", "2026-12-10", "this_month"))).toMatchObject({ from: "2026-11-01", to: "2026-11-10" });
    expect(comparePeriod(f("2026-03-01", "2026-03-31", "this_month"))).toMatchObject({ from: "2026-02-01", to: "2026-02-28" });
    expect(comparePeriod(f("2026-11-01", "2026-11-30", "last_month"))).toMatchObject({ from: "2026-10-01", to: "2026-10-31" });
    expect(comparePeriod(f("2027-04-01", "2028-02-29", "fy"))).toMatchObject({ from: "2026-04-01", to: "2027-02-28" });
    expect(comparePeriod(f("2026-12-05", "2026-12-06"))).toMatchObject({ from: "2026-12-03", to: "2026-12-04" });
  });
});

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
(url ? describe : describe.skip)("against the database", () => {
  it("saves targets by permission and branch, and the report measures them", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    const ROLLBACK = new Error("rollback");
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!, bid = business.id;
        const one = async (q: ReturnType<typeof sql>) => Number((await tx.execute<{ id: number }>(q))[0]!.id);
        const user = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const A = await one(sql`insert into locations (business_id, name) values (${bid}, 'T-Target A') returning id`);
        const B = await one(sql`insert into locations (business_id, name) values (${bid}, 'T-Target B') returning id`);
        const all = new Set(PERMISSIONS.map((p) => p.key));
        const boss = { user, business: { ...business, timeZone: "UTC", enabledModules: { repair: true, rental: true } }, permissions: all, denied: new Set<string>(), locationIds: [] } as unknown as Session;
        const only = (ids: number[], ...drop: string[]) => ({ ...boss, permissions: new Set([...all].filter((k) => k !== "location.access_all" && !drop.includes(k))), locationIds: ids }) as unknown as Session;
        const targets = async (id: number) => (await tx.execute<{ targets: BranchTargets }>(sql`select targets from locations where id = ${id}`))[0]!.targets;
        const now = thisMonth(boss), put = (s: Session, id: number, values: Record<string, string>, month: string | null = null) => saveTargetsTx(tx as never, s, { month, rows: [{ id, values }] });

        // who
        await expect(put(only([A], "location.targets"), A, { sales: "1" })).rejects.toThrow(/location.targets/);
        await expect(put(only([A]), B, { sales: "1" })).rejects.toThrow("Branch not found");
        await expect(put(boss, A, { sales: "-1" })).rejects.toThrow("0 or more"); await expect(put(boss, A, { repairs: "1.5" })).rejects.toThrow("Whole jobs");
        await expect(put(boss, A, { sales: "1" }, "2001-01")).rejects.toThrow("Pick a month");
        // what
        expect(await put(only([A]), A, { sales: "1000", repairs: "2", profit: "" })).toEqual({ changed: 1 });
        expect(await put(boss, A, { sales: "1000.00", repairs: "2", profit: "" })).toEqual({ changed: 0 });
        expect(monthTarget(await targets(A), "sales", now)).toBe("1000.00"); expect(monthTarget(await targets(A), "repairs", now)).toBe("2");
        await put(boss, A, { sales: "5000" }, addMonths(now, 1));
        expect(monthTarget(await targets(A), "sales", addMonths(now, 1))).toBe("5000.00"); expect(monthTarget(await targets(A), "sales", addMonths(now, 2))).toBe("1000.00");
        // a module that is off is left as it was
        await put({ ...boss, business: { ...boss.business!, enabledModules: {} } } as unknown as Session, A, { sales: "1000", repairs: "99" });
        expect(monthTarget(await targets(A), "repairs", now)).toBe("2");

        // the location form: the boxes become `targets`; without the permission they are ignored and nothing is lost
        const form = async (s: Session, id: number | null, v: Record<string, unknown>) => { const values: Record<string, unknown> = { name: "x", ...v }; await targetsFromForm(tx as never, s, id, values); return values; };
        expect((await form(boss, null, { target_sales: 700, target_repairs: null })).targets).toEqual({ from: { [now]: expect.objectContaining({ sales: "700.00" }) }, only: {} });
        expect(await form(only([A], "location.targets"), A, { target_sales: 5 })).toEqual({ name: "x" });
        expect(targetsToForm({ id: A, targets: await targets(A) }, boss)).toMatchObject({ target_sales: "1000", target_repairs: "2", target_profit: null });
        expect(locationsCfg.fields.filter((x) => x.name.startsWith("target_") && (!x.when || x.when(only([A], "location.targets"))))).toEqual([]);
        const kept = await targets(A);
        const input = (x: Record<string, unknown>) => ({ ...Object.fromEntries(locationsCfg.fields.map((y) => [y.name, y.type === "checkbox" ? y.name === "isActive" : ""])), ...x });
        const roomy = { ...boss, sub: { features: { maxLocations: 99 } } } as unknown as Session;
        const saved = async (s: Session, id: number | null, x: Record<string, unknown>) => { h.session = s; const r = id ? await updateSimple(locationsCfg, id, input(x)) : await createSimple(locationsCfg, input(x)); if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.data.id; };
        const made = await saved(roomy, null, { name: "T-Target C", target_sales: "2500", target_repairs: "30" });
        expect(monthTarget(await targets(made), "sales", now)).toBe("2500.00"); expect(monthTarget(await targets(made), "repairs", now)).toBe("30");
        await saved(roomy, made, { name: "T-Target C", target_sales: "", target_repairs: "30" });
        await expect(saved(roomy, made, { name: "T-Target C", target_repairs: "2.5" })).rejects.toThrow(/target_repairs.*Whole jobs only/);
        expect(monthTarget(await targets(made), "sales", now)).toBeNull(); expect(monthTarget(await targets(made), "repairs", now)).toBe("30");
        await saved(only([made], "location.targets"), made, { name: "T-Target C2" });
        expect(monthTarget(await targets(made), "repairs", now)).toBe("30"); expect(await targets(A)).toEqual(kept);
        await tx.execute(sql`delete from locations where id = ${made}`);

        // the report, on a finished month long ago: the first target counts there too
        const contact = await one(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', 'T-Customer', '9000000002') returning id`);
        const tech = await one(sql`insert into users (business_id, first_name, username) values (${bid}, 'T-Tech', ${`t-${ulid()}`}) returning id`);
        const doc = (loc: number, total: number, day: string, sub: string | null = null, type = "sale", parent: number | null = null) => one(sql`insert into documents (public_id, business_id, type, sub_type, status, doc_date, created_by, location_id, contact_id, subtotal, shipping_charges, grand_total, paid_total, parent_id)
          values (${ulid()}, ${bid}, ${type}, ${sub}, 'final', ${`${day} 12:00:00+00`}::timestamptz, ${user.id}, ${loc}, ${contact}, 0, ${total}, ${total}, 0, ${parent}) returning id`);
        await doc(A, 900, "2001-03-10"); await doc(B, 400, "2001-03-11"); await doc(A, 600, "2001-02-10");
        const fix = await doc(A, 250, "2001-03-12", "repair"); await doc(A, 50, "2001-03-13", null, "sale_return", fix); await doc(A, 75, "2001-03-12", "rental");
        const job = (loc: number, status: string, created: string, x: { closed?: string; bill?: number; again?: number } = {}) => one(sql`insert into repair_jobs (business_id, location_id, job_no, contact_id, status, created_at, updated_at, delivered_at, technician_id, sale_document_id, reopened_from_job_id, public_token, created_by)
          values (${bid}, ${loc}, ${`T-${ulid()}`}, ${contact}, ${status}, ${`${created} 08:00:00+00`}::timestamptz, ${`${x.closed ?? created} 08:00:00+00`}::timestamptz, ${status === "delivered" ? sql`${`${x.closed} 08:00:00+00`}::timestamptz` : null}, ${tech}, ${x.bill ?? null}, ${x.again ?? null}, ${ulid()}, ${user.id}) returning id`);
        const first = await job(A, "delivered", "2001-02-26", { closed: "2001-03-02", bill: fix }); // in the shop on the 1st, 4 days
        await job(A, "delivered", "2001-03-05", { closed: "2001-03-07" }); await job(A, "received", "2001-03-20", { again: first });
        await job(A, "delivered", "2001-02-01", { closed: "2001-02-03" }); await job(B, "delivered", "2001-03-30", { closed: "2001-04-02" }); // still in at the end of March
        const def = getReport("branches")!, month = { from: "2001-03-01", to: "2001-03-31" };
        const tab = async (s: Session, view: string, x: Record<string, string> = {}) => runReport(s, def, readFilters(s, def, { ...month, view, ...x }, await def.params!(s)));
        const at = (rows: Array<Record<string, unknown>>, name: string) => rows.find((r) => r.branch === name)!;

        const sales = await tab(boss, "sales");
        expect(at(sales.rows, "T-Target A")).toMatchObject({ sales: "900.00", target: "1000.00", reached: "90.0", reached_bad: 1, was: "600.00", change: "50.00" });
        expect(String(at(sales.rows, "T-Target A").reached_note)).toMatch(/^Short by .*100$/);
        expect(at(sales.rows, "T-Target B")).toMatchObject({ sales: "400.00", target: null, reached: null });
        expect(sales.totals).toMatchObject({ sales: "1300.00", target: "1000.00", reached: "90.0" }); // B has no target, so its sales are not counted as reaching A's
        expect(at((await tab(boss, "summary")).sections![0]!.rows, "T-Target A")).toMatchObject({ sales: "900.00", repair_income: "200.00", rental_income: "75.00", repairs: "2", sales_bar: "90.0" });

        const rep = await tab(boss, "repairs");
        expect(at(rep.rows, "T-Target A")).toMatchObject({ before: "1", received: "2", done: "2", returned: "0", pending: "1", days: "3.000", income: "200.00", target: "2", reached_note: "Reached" });
        expect(at(rep.rows, "T-Target B")).toMatchObject({ before: "0", received: "1", done: "0", pending: "1" });
        for (const r of [...rep.rows, rep.totals!]) expect(Number(r.before) + Number(r.received) - Number(r.done) - Number(r.returned)).toBe(Number(r.pending));
        // the technician's money and jobs are the branch's: the return counts against the job's technician
        expect(rep.sections!.find((x) => x.title === "By technician")!.rows.find((r) => r.person === "T-Tech" && r.branch === "T-Target A")).toMatchObject({ done: 2, income: "200.00", avg_days: "3.0", back: 1 });
        const staff = await tab(boss, "staff");
        expect(staff.totals).toMatchObject({ sales: sales.totals!.sales, income: rep.totals!.income, done: "2" });
        expect(at((await tab(only([A]), "staff")).rows, "T-Target B")).toBeUndefined();
        expect((await tab(only([A], "report.sales", "sale.view_all"), "staff")).columns.map((c) => c.key)).not.toContain("sales");

        const pl = await tab(boss, "profit");
        expect(pl.rows.find((r) => r.line === "Profit target")).toMatchObject({ [`b${A}`]: null });
        // no targets and nobody to set them: no empty columns
        await tx.execute(sql`update locations set targets = '{}'::jsonb where business_id = ${bid}`);
        expect((await tab(only([A], "location.targets"), "sales")).columns.map((c) => c.key)).not.toContain("target");
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  }, 60_000);
});
