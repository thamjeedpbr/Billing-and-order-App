import "../src/lib/env/load";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { lastDay, monthsDue, type DepreciationPlan } from "../src/lib/accounts/depreciation";
import { balanceSheet, profitLoss } from "../src/lib/services/accounts-reports";
import { ledgerBalances } from "../src/lib/services/gl";
import { deleteLedgerTx, saveLedgerTx } from "../src/lib/services/chart-ledger-post";
import { cancelJournalTx } from "../src/lib/services/journal-post";
import { cancelExpense, createExpense, updateExpense } from "../src/lib/services/expenses";
import { assetSchema, fixedAssets, postDepreciationTx, removeAssetTx, saveAssetTx } from "../src/lib/services/fixed-assets";
import { JOB_REGISTRY } from "../src/lib/jobs/queue";
import { readMeta } from "../src/lib/sync/meta";

/** Fixed assets and depreciation (modules/accounting.md §Fixed assets). Database tests are rolled back. */
const h = vi.hoisted(() => ({ tx: null as unknown, session: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("@/lib/auth/session", async (orig) => {
  const m = await orig<typeof import("../src/lib/auth/session")>();
  const get = async () => h.session as Session;
  return { ...m, assertServerSession: () => {}, getSession: get, requireSession: get, requirePermission: async () => h.session as Session };
});
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
const n = (v: unknown) => Number(v ?? 0);
const NOW = new Date("2027-04-05T06:00:00Z");
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: NOW }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const plan = (p: Partial<DepreciationPlan>): DepreciationPlan => ({ cost: 50000, method: "straight", inUseFrom: "2026-12-26", lifeYears: 5, yearlyRate: null, scrapValue: 0, openingDepreciation: 0, openingUpto: null, ...p });
const due = (p: Partial<DepreciationPlan>, upTo: string, more = {}) => monthsDue(plan(p), [], { upTo, fyStartMonth: 4, ...more });
const sum = (e: Array<{ amount: string }>) => Number(e.reduce((a, x) => a + Number(x.amount), 0).toFixed(2));

describe("the monthly figures", () => {
  it("equal months: the first by the day, the last takes what is left", () => {
    const { due: d } = due({}, "2040-01");
    expect(d.slice(0, 3)).toEqual([{ month: "2026-12", amount: "161.29" }, { month: "2027-01", amount: "833.33" }, { month: "2027-02", amount: "833.33" }]);
    expect(d.at(-1)!.month).toBe("2031-12");
    expect(d.length).toBe(61);
    expect(sum(d)).toBe(50000);
    expect(lastDay(plan({}))).toBe("2031-12-25");
    expect(sum(due({ scrapValue: 5000 }, "2040-01").due)).toBe(45000);
    expect(due({ cost: 120000, inUseFrom: "2026-04-01", lifeYears: 10 }, "2026-05").due.map((e) => e.amount)).toEqual(["1000.00", "1000.00"]);
  });
  it("reducing: the same each month of a financial year, then less, never below the end value", () => {
    const van = { cost: 600000, method: "reducing" as const, inUseFrom: "2026-04-01", lifeYears: null, yearlyRate: 15 };
    const { due: d } = due(van, "2027-04");
    expect(d.slice(0, 12).every((e) => e.amount === "7500.00")).toBe(true);
    expect(d[12]!.amount).toBe("6375.00"); // 15% of 5,10,000
    expect(sum(due({ ...van, scrapValue: 590000 }, "2030-01").due)).toBe(10000);
  });
  it("an older asset goes on from what was charged before", () => {
    // 1,20,000 over 10 years, two years charged elsewhere
    const { due: d } = due({ cost: 120000, inUseFrom: "2024-04-01", lifeYears: 10, openingDepreciation: 24000, openingUpto: "2026-03-31" }, "2040-01");
    expect(d[0]).toEqual({ month: "2026-04", amount: "1000.00" });
    expect(d.at(-1)!.month).toBe("2034-03");
    expect(sum(d)).toBe(96000);
  });
  it("leaves out locked months and names them; nothing without a method", () => {
    const r = due({}, "2027-03", { lockedUntil: "2027-01-31" });
    expect(r.skipped).toEqual(["2026-12", "2027-01"]);
    expect(r.due.map((e) => e.month)).toEqual(["2027-02", "2027-03"]);
    expect(sum(due({}, "2040-01", { lockedUntil: "2027-01-31" }).due)).toBe(50000); // spread over the months left
    expect(due({ method: null }, "2030-01").due).toEqual([]);
    expect(due({ method: "none" }, "2030-01").due).toEqual([]);
  });
});

async function inRollback(fn: (c: { tx: Tx; session: Session; loc: number }) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (t) => {
      const tx = t as unknown as Tx; h.tx = tx;
      const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
      const bid = business.id;
      const user = (await tx.query.users.findFirst({ where: (u, { eq: e }) => e(u.businessId, bid) }))!;
      const loc = (await tx.select().from(schema.locations).where(eq(schema.locations.businessId, bid)).orderBy(schema.locations.id).limit(1))[0]!;
      await tx.execute(sql`update businesses set books_locked_until = null, fy_start_month = 4, time_zone = 'Asia/Kolkata' where id = ${bid}`);
      const session = { user, business: { ...business, booksLockedUntil: null, fyStartMonth: 4, timeZone: "Asia/Kolkata" }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [loc.id] } as unknown as Session;
      h.session = session;
      await fn({ tx, session, loc: loc.id });
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}
const ok = <T,>(r: { ok: true; data: T } | { ok: false; error: { message: string } }) => { if (!r.ok) throw new Error(r.error.message); return r.data; };
const refused = (r: { ok: boolean; error?: { message: string } }) => { expect(r.ok).toBe(false); return r.error!.message; };

/** A fresh asset type, and helpers that read the books of it. */
async function setUp(tx: Tx, session: Session, loc: number) {
  const { id: type } = await saveLedgerTx(tx, session, { id: null, name: `Test machines ${process.pid}-${Math.random()}`, groupKey: "fixed_assets", openingBalance: 0, openingDc: "dr", note: null });
  const save = (v: Record<string, unknown>) => tx.transaction((sp) => saveAssetTx(sp as unknown as Tx, session, assetSchema.parse(v)));
  const buy = async (amount: number, day: string, tax = 0) => ok(await createExpense({ locationId: loc, docDate: day, referenceNo: null, notes: "Counter computer", assetLedgerId: type, amount, taxAmount: tax, payNow: false })).id;
  const at = async (to: string, key = `ledger:${type}`) => n((await ledgerBalances(session, { to })).find((b) => b.key === key)?.closing);
  const row = async () => (await fixedAssets(session)).rows.find((r) => r.ledgerId === type);
  const lock = (day: string | null) => tx.execute(sql`update businesses set books_locked_until = ${day}::date where id = ${session.business!.id}`);
  const entries = async (assetId: number) => (await tx.select().from(schema.depreciationEntries).where(and(eq(schema.depreciationEntries.assetId, assetId), isNull(schema.depreciationEntries.reversalJournalId))).orderBy(asc(schema.depreciationEntries.month)));
  return { type, save, buy, at, row, lock, entries };
}

run("fixed assets in the books", () => {
  it("a purchase is listed by itself; its depreciation is a cost and lowers the asset, once", { timeout: 90_000 }, async () => {
    await inRollback(async ({ tx, session, loc }) => {
      const t = await setUp(tx, session, loc);
      const doc = await t.buy(50000, "2026-12-26", 9000);
      let a = (await t.row())!;
      expect(a).toMatchObject({ documentId: doc, name: "Counter computer", cost: "50000.00", inUseFrom: "2026-12-26", method: null, value: "50000.00" });
      const [same] = await tx.execute<{ same: boolean }>(sql`select f.uid = d.uid as same from fixed_assets f join documents d on d.id = f.document_id where f.id = ${a.id}`);
      expect(same!.same).toBe(true); // a PC and the website make the same row
      expect(await postDepreciationTx(tx, session.business!.id)).toEqual({ months: 0 }); // no method yet

      const depBefore = await t.at("2027-03-31", "sys:depreciation"), pl = async () => n((await profitLoss(session, { from: "2026-04-01", to: "2027-03-31" })).netProfit);
      const before = await pl();
      await t.save({ id: a.id, name: "Office computer", inUseFrom: "2026-12-26", method: "straight", lifeYears: 5 });
      a = (await t.row())!;
      expect(a).toMatchObject({ name: "Office computer", soFar: "2661.28", value: "47338.72", thisMonth: "833.33" }); // 26 Dec – 31 Mar
      expect(await t.at("2027-03-31")).toBe(47338.72);
      expect(await t.at("2026-12-31")).toBe(49838.71);
      expect(Number((await t.at("2027-03-31", "sys:depreciation") - depBefore).toFixed(2))).toBe(2661.28);
      expect(Number((before - await pl()).toFixed(2))).toBe(2661.28);
      expect(Math.abs(n((await balanceSheet(session, "2027-03-31")).difference))).toBeLessThan(0.01);
      // again: nothing more; a month later: one more
      expect(await postDepreciationTx(tx, session.business!.id)).toEqual({ months: 0 });
      await postDepreciationTx(tx, session.business!.id, new Date("2027-05-01T06:00:00Z"));
      expect((await t.entries(a.id)).map((e) => n(e.amount))).toEqual([161.29, 833.33, 833.33, 833.34, 833.33].map((x) => expect.closeTo(x, 1)));
    });
  });

  it("the app's journals can't be cancelled alone; a type in use can't be deleted", { timeout: 90_000 }, async () => {
    await inRollback(async ({ tx, session, loc }) => {
      const t = await setUp(tx, session, loc);
      const { id } = await t.save({ name: "Old fridge", ledgerId: t.type, cost: 12000, inUseFrom: "2027-01-01", method: "straight", lifeYears: 1 });
      const [e] = await t.entries(id);
      await expect(tx.transaction((sp) => cancelJournalTx(sp as unknown as Tx, session, e!.journalId))).rejects.toThrow(/Fixed assets/);
      await expect(tx.transaction((sp) => deleteLedgerTx(sp as unknown as Tx, session, t.type))).rejects.toThrow();
      const [l] = await tx.select().from(schema.ledgers).where(eq(schema.ledgers.id, t.type));
      await expect(tx.transaction((sp) => saveLedgerTx(sp as unknown as Tx, session, { id: t.type, name: l!.name, groupKey: "current_assets", openingBalance: 0, openingDc: "dr", note: null }))).rejects.toThrow(/Fixed Assets/);
      // entered by mistake: off the list, and the books as before
      await removeAssetTx(tx, session, id);
      expect(await t.row()).toBeUndefined();
      expect(await t.at("2027-01-31")).toBe(0);
      expect(await t.at("2027-04-30")).toBe(0);
    });
  });

  it("locked months are never posted into, and are named", { timeout: 90_000 }, async () => {
    await inRollback(async ({ tx, session, loc }) => {
      const t = await setUp(tx, session, loc);
      await t.buy(12000, "2026-12-01");
      await t.lock("2027-01-31");
      const id = (await t.row())!.id;
      await t.save({ id, name: "Printer", inUseFrom: "2026-12-01", method: "straight", lifeYears: 1 });
      expect((await t.entries(id)).map((e) => [e.month, n(e.amount)])).toEqual([["2027-02-01", 1200], ["2027-03-01", 1200]]); // 10 months left
      expect((await fixedAssets(session)).skipped).toEqual(expect.arrayContaining(["December 2026", "January 2027"]));
      expect(await t.at("2027-01-31")).toBe(12000);
      // unlocked: worked out again, all four months
      await t.lock(null);
      await t.save({ id, name: "Printer", inUseFrom: "2026-12-01", method: "straight", lifeYears: 1, restart: true });
      expect((await t.entries(id)).map((e) => n(e.amount))).toEqual([1000, 1000, 1000, 1000]);
      expect(await t.at("2027-01-31")).toBe(10000);
      // locked again over posted months: working it out again is refused, and changes nothing
      await t.lock("2027-02-28");
      await expect(t.save({ id, name: "Printer", inUseFrom: "2026-12-01", method: "straight", lifeYears: 2, restart: true })).rejects.toThrow(/locked/);
      expect((await t.entries(id)).length).toBe(4);
    });
  });

  it("changes count from the next month; the bill's edits and cancel carry over", { timeout: 90_000 }, async () => {
    await inRollback(async ({ tx, session, loc }) => {
      const t = await setUp(tx, session, loc);
      const doc = await t.buy(12000, "2027-01-01");
      const id = (await t.row())!.id;
      const set = { id, name: "Laptop", inUseFrom: "2027-01-01", method: "straight" };
      await t.save({ ...set, lifeYears: 1 });
      expect((await t.row())!.value).toBe("9000.00");
      await t.save({ ...set, lifeYears: 2 });
      expect((await t.row())!).toMatchObject({ value: "9000.00", thisMonth: "428.57" }); // 9,000 over the 21 months left
      await expect(t.save({ ...set, inUseFrom: "2027-02-01", lifeYears: 2 })).rejects.toThrow(/again/);
      await expect(t.save({ ...set, lifeYears: 2, scrapValue: 9500 })).rejects.toThrow(/more than the price/);

      const { id: other } = await saveLedgerTx(tx, session, { id: null, name: `Other ${Math.random()}`, groupKey: "fixed_assets", openingBalance: 0, openingDc: "dr", note: null });
      const edit = { id: doc, locationId: loc, docDate: "2027-01-01", referenceNo: null, notes: null, assetLedgerId: t.type, taxAmount: 0 };
      expect(refused(await updateExpense({ ...edit, amount: 2000 }))).toMatch(/depreciation already posted/);
      expect(refused(await updateExpense({ ...edit, amount: 12000, assetLedgerId: other }))).toMatch(/type can't be changed/);
      ok(await updateExpense({ ...edit, amount: 15000 }));
      expect((await t.row())!).toMatchObject({ cost: "15000.00", value: "12000.00", name: "Laptop" });

      ok(await cancelExpense({ id: doc }));
      expect(await t.row()).toBeUndefined();
      expect(await t.entries(id)).toEqual([]);
      for (const day of ["2027-01-31", "2027-02-28", "2027-04-30"]) expect(await t.at(day)).toBe(0);
    });
  });

  it("an older asset isn't booked twice, and a wrong opening balance is pointed out", { timeout: 90_000 }, async () => {
    await inRollback(async ({ tx, session, loc }) => {
      const t = await setUp(tx, session, loc);
      await t.save({ name: "Shelves", ledgerId: t.type, cost: 120000, inUseFrom: "2024-04-01", method: "straight", lifeYears: 10, openingDepreciation: 34000, openingUpto: "2027-01-31" });
      expect((await t.row())!).toMatchObject({ soFar: "36000.00", value: "84000.00", thisMonth: "1000.00" });
      const [l] = await tx.select().from(schema.ledgers).where(eq(schema.ledgers.id, t.type));
      expect((await fixedAssets(session)).differs).toContainEqual({ name: l!.name, books: "-2000.00", list: "84000.00" });
      await saveLedgerTx(tx, session, { id: t.type, name: l!.name, groupKey: "fixed_assets", openingBalance: 86000, openingDc: "dr", note: null });
      expect((await fixedAssets(session)).differs.find((d) => d.name === l!.name)).toBeUndefined();
      await expect(t.save({ name: "X", ledgerId: t.type, cost: 100, inUseFrom: "2024-04-01", method: "none", openingDepreciation: 50 })).rejects.toThrow(/charged up to/);
      await expect(t.save({ name: "X", ledgerId: t.type, cost: 100, inUseFrom: "2028-04-01", method: "none" })).rejects.toThrow(/hasn't come/);
    });
  });

  it("the nightly job posts the month that ended", { timeout: 90_000 }, async () => {
    await inRollback(async ({ tx, session, loc }) => {
      const t = await setUp(tx, session, loc);
      const { id } = await t.save({ name: "Oven", ledgerId: t.type, cost: 24000, inUseFrom: "2027-03-01", method: "straight", lifeYears: 2 });
      expect((await t.entries(id)).length).toBe(1);
      vi.setSystemTime(new Date("2027-04-30T20:00:00Z")); // already 1 May in the shop
      await JOB_REGISTRY.depreciation_daily!.handler({} as never);
      expect((await t.entries(id)).map((e) => [e.month, n(e.amount)])).toEqual([["2027-03-01", 1000], ["2027-04-01", 1000]]);
      const [j] = await tx.select().from(schema.journals).where(eq(schema.journals.id, (await t.entries(id))[1]!.journalId));
      expect(j!.narration).toBe("Depreciation, April 2027");
    });
  });

  it("a PC that syncs sets it up but never posts", { timeout: 90_000 }, async () => {
    await inRollback(async ({ tx, session, loc }) => {
      const t = await setUp(tx, session, loc);
      vi.stubEnv("APP_RUNTIME", "desktop"); vi.stubEnv("DESKTOP_DEVICE_TOKEN", "x"); vi.stubEnv("DESKTOP_LICENCE_FILE", ""); vi.stubEnv("DESKTOP_SETUP", "");
      const doc = await t.buy(12000, "2027-01-01");
      const [a] = await tx.select().from(schema.fixedAssets).where(eq(schema.fixedAssets.documentId, doc));
      await t.save({ id: a!.id, name: "Laptop", inUseFrom: "2027-01-01", method: "straight", lifeYears: 1 });
      expect(await postDepreciationTx(tx, session.business!.id)).toEqual({ months: 0 });
      expect(await t.entries(a!.id)).toEqual([]);
      vi.stubEnv("DESKTOP_DEVICE_TOKEN", ""); // a shop PC on its own does
      await postDepreciationTx(tx, session.business!.id);
      expect((await t.entries(a!.id)).length).toBe(3);
    });
  });

  it("its links travel as uids, assets before their months", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    try {
      const meta = await readMeta(client);
      expect(meta.tables.get("fixed_assets")!.refs.map((r) => r.col)).toEqual(expect.arrayContaining(["ledger_id", "document_id", "business_id", "created_by"]));
      expect(meta.tables.get("depreciation_entries")!.refs.map((r) => r.col)).toEqual(expect.arrayContaining(["asset_id", "journal_id", "reversal_journal_id"]));
      expect(meta.order.indexOf("fixed_assets")).toBeLessThan(meta.order.indexOf("depreciation_entries"));
    } finally { await client.end(); }
  });
});
