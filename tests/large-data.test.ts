import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { CONTACT_LINES, trialBalance } from "../src/lib/services/accounts-reports";
import { ledgerStatement } from "../src/lib/services/gl";
import { partyOptions } from "../src/lib/services/party-options";
import { partyStatement } from "../src/lib/services/money";
import { contactLedger } from "../src/lib/services/ledger";
import { rentalItems } from "../src/lib/services/rental-queries";
import { paymentAccountStatement } from "../src/lib/services/account-statement";
import { localDay } from "../src/lib/dates";
import { listExpenses } from "../src/lib/services/expenses";
import { contactStatementPage, contactStatementRows } from "../src/lib/services/list-actions";
import { parkedSales, posCatalog, posItemsAction, searchCustomersAction } from "../src/lib/services/sales";
import { openPartRequests } from "../src/lib/services/repair-extras";
import { recentVideos } from "../src/lib/services/video";
import { findLaneCustomers } from "../src/lib/services/lanes";
import { listChats, readChat } from "../src/lib/services/whatsapp-inbox";
import { pendingOrders } from "../src/lib/services/sales-orders";

/**
 * Screens that must keep working when a business has a lot of data: the trial balance rolls small contact ledgers up
 * into one line (totals unchanged), the ledger statement pages with the running balance carried over, and the
 * customer / supplier pickers search on the server instead of capping the list. One transaction, rolled back.
 */
const h = vi.hoisted(() => ({ tx: null as unknown, session: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("@/lib/auth/session", async (orig) => {
  const m = await orig<typeof import("../src/lib/auth/session")>();
  const get = async () => h.session as Session;
  return { ...m, assertServerSession: () => {}, getSession: get, requireSession: get, requirePermission: async () => h.session as Session };
});

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("large data: accounts reports, ledger paging, party search", () => {
  it("rolls up, pages and searches", { timeout: 60000 }, async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx: Tx) => {
        h.tx = tx;
        const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
        const bid = business.id;
        const admin = (await tx.select().from(schema.users).where(eq(schema.users.businessId, bid)).orderBy(schema.users.id).limit(1))[0]!;
        const session = { user: admin, business, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [] } as unknown as Session;
        h.session = session;
        const stamp = Date.now();
        const tag = `Bulk${stamp}`;

        // 130 customers, each with an opening balance (customer i owes i × 10)
        const people = await tx.insert(schema.contacts).values(Array.from({ length: 130 }, (_, i) => ({
          businessId: bid, kind: "customer", displayName: `${tag} ${i + 1}`, mobile: `+91 90${String(stamp).slice(-4)} ${String(i + 1).padStart(4, "0")}`,
          openingBalance: String((i + 1) * 10), openingBalanceType: "receivable",
        }))).returning({ id: schema.contacts.id });

        // trial balance: at most CONTACT_LINES contacts one by one, the rest in one line; the group total is unchanged
        const tb = await trialBalance(session, { from: "2033-04-01", to: "2034-03-31" });
        const debtors = tb.groups.find((g) => g.key === "debtors")!;
        const contactLines = debtors.ledgers.filter((l) => l.key.startsWith("contact:"));
        const more = debtors.ledgers.find((l) => l.key === "more:debtors");
        expect(contactLines.length).toBe(CONTACT_LINES);
        expect(more?.href).toContain("/contacts/customers");
        const shown = debtors.ledgers.reduce((a, l) => a + Number(l.closing), 0);
        expect(shown).toBeCloseTo(Number(debtors.total), 2);
        expect(contactLines.some((l) => l.key === `contact:${people[129]!.id}`)).toBe(true); // the largest stays
        expect(tb.difference).toBe("0.00");

        // ledger statement: one opening entry before the window, 10 in it; pages of 3 = the whole statement
        const who = people[0]!.id;
        const doc = (n: number, at: string, amt: number) => ({ publicId: `ld${stamp}${n}`, businessId: bid, type: "sale", status: "final", docDate: new Date(at), createdBy: admin.id, contactId: who, docNo: `LD${stamp}-${n}`, grandTotal: String(amt) });
        await tx.insert(schema.documents).values([doc(0, "2033-04-20T06:00:00Z", 500), ...Array.from({ length: 10 }, (_, i) => doc(i + 1, `2033-05-${String(i + 1).padStart(2, "0")}T06:00:00Z`, 100 + i))]);
        const range = { from: "2033-05-01", to: "2033-05-31" };
        const full = await ledgerStatement(session, `contact:${who}`, range);
        expect(full.lines.length).toBe(10);
        expect(full.opening).toBe("510.00"); // opening balance 10 + the April bill
        const pages = [];
        for (let p = 1; p <= 4; p++) pages.push(await ledgerStatement(session, `contact:${who}`, range, { page: p, size: 3 }));
        expect(pages.flatMap((p) => p.lines)).toEqual(full.lines);
        expect(pages[3]!.lines.length).toBe(1);
        expect(pages.every((p) => p.total === 10 && p.closing === full.closing && p.debit === full.debit)).toBe(true);
        expect(pages[1]!.lines[0]!.balance).toBe(String((510 + 100 + 101 + 102 + 103).toFixed(2))); // carried from page 1

        // the latest few (snapshot cards): the last entries with their running balances
        expect((await ledgerStatement(session, `contact:${who}`, range, { last: 3 })).lines).toEqual(full.lines.slice(-3));

        // contact statement paged in SQL = the JS walk: same rows, balances, opening (April bill folded in) and totals
        const cl = await contactLedger(tx, who, "customer", range);
        const cp = [1, 2, 3, 4].map((n) => contactLedger(tx, who, "customer", { ...range, page: { page: n, size: 3 } }));
        const cps = await Promise.all(cp);
        expect(cps.reverse().flatMap((x) => x.rows)).toEqual(cl.rows); // page 1 = the latest 3
        expect(cps.every((x) => x.opening === "510.00" && x.closing === cl.closing && x.total === 10 && x.debit === cl.debit && x.credit === cl.credit)).toBe(true);
        expect((await contactLedger(tx, who, "customer", { ...range, page: { last: 2 } })).rows).toEqual(cl.rows.slice(-2));
        const allTime = await contactLedger(tx, who, "customer");
        expect((await contactLedger(tx, who, "customer", { page: { last: 1 } })).closing).toBe(allTime.closing);

        // the contact page's statement (list-actions): pages of 100 from the latest back, the CSV gets the whole period
        const busyId = people[1]!.id;
        await tx.insert(schema.documents).values(Array.from({ length: 150 }, (_, i) => ({ ...doc(2000 + i, `2033-05-${String((i % 28) + 1).padStart(2, "0")}T1${i % 10}:00:00Z`, 3 + i), contactId: busyId })));
        const whole = await contactStatementRows(busyId, "customer", range);
        const [cp1, cp2] = [await contactStatementPage(busyId, "customer", range, 1), await contactStatementPage(busyId, "customer", range, 2)];
        expect([whole.length, cp1.total, cp1.rows.length, cp2.rows.length]).toEqual([150, 150, 100, 50]);
        expect([...cp2.rows, ...cp1.rows]).toEqual(whole);
        expect((await contactStatementPage(busyId, "customer", { ...range, items: true }, 1)).rows.every((r) => Array.isArray(r.lines))).toBe(true);
        expect(await contactStatementPage(busyId + 10_000_000, "customer", range, 1)).toEqual({ rows: [], total: 0 }); // not this business's
        await tx.delete(schema.documents).where(and(eq(schema.documents.contactId, busyId), sql`${schema.documents.docNo} like ${`LD${stamp}-2%`}`));

        // statement modal: 120 more bills for another customer in the same window → pages of 100
        const busy = people[1]!.id;
        await tx.insert(schema.documents).values(Array.from({ length: 120 }, (_, i) => ({ ...doc(1000 + i, `2033-05-${String((i % 28) + 1).padStart(2, "0")}T0${i % 10}:00:00Z`, 10 + i), contactId: busy })));
        const q = { kind: "customer" as const, id: busy, from: range.from, to: range.to };
        const [m1, m2, mAll] = [await partyStatement({ ...q, page: 1 }), await partyStatement({ ...q, page: 2 }), await partyStatement({ ...q, all: true })];
        expect([m1.total, m1.rows.length, m2.rows.length, mAll.rows.length]).toEqual([120, 100, 20, 120]);
        expect(m1.newestFirst).toBe(true);
        expect([...m2.ledger!.rows, ...m1.ledger!.rows]).toEqual(mAll.ledger!.rows); // page 1 = the latest 100
        expect(m1.totalDebit).toBe(mAll.totalDebit); // totals are the period's, not the page's
        // a GL ledger (sys:sales: every bill above) pages in SQL from the oldest entry
        const g = { kind: "ledger" as const, id: 0, key: "sys:sales", from: range.from, to: range.to };
        const [g1, g2, gAll] = [await partyStatement({ ...g, page: 1 }), await partyStatement({ ...g, page: 2 }), await partyStatement({ ...g, all: true })];
        expect([g1.total, g1.rows.length, g2.rows.length]).toEqual([gAll.rows.length, 100, gAll.rows.length - 100]);
        expect([...g1.rows, ...g2.rows]).toEqual(gAll.rows);

        // cash / bank account statement paged in SQL = the walk: 25 payments, 7 before the window (folded into the opening)
        const [acct] = await tx.insert(schema.paymentAccounts).values({ businessId: bid, name: `${tag} bank`, openingBalance: "1000" }).returning({ id: schema.paymentAccounts.id });
        const [loc] = await tx.select({ id: schema.locations.id }).from(schema.locations).where(eq(schema.locations.businessId, bid)).limit(1);
        const [cash] = await tx.select({ id: schema.paymentMethods.id }).from(schema.paymentMethods).where(eq(schema.paymentMethods.businessId, bid)).limit(1);
        await tx.insert(schema.payments).values(Array.from({ length: 25 }, (_, i) => ({ businessId: bid, locationId: loc!.id, accountId: acct!.id, contactId: who, direction: i % 3 ? "in" as const : "out" as const,
          paymentMethodId: cash!.id, amount: String(10 + i + 0.255), paidAt: new Date(`2033-0${i < 7 ? 4 : 5}-${String((i % 20) + 1).padStart(2, "0")}T0${i % 10}:00:00Z`), createdBy: admin.id })));
        const aq = { kind: "account" as const, id: acct!.id, from: range.from, to: range.to };
        const aAll = await partyStatement({ ...aq, all: true });
        const ap = [await partyStatement({ ...aq, page: 1 }), await partyStatement({ ...aq, page: 2 })];
        expect(aAll.rows.length).toBe(18);
        expect(ap.map((x) => [x.total, x.opening, x.closing, x.totalDebit, x.totalCredit])).toEqual([0, 1].map(() => [18, aAll.opening, aAll.closing, aAll.totalDebit, aAll.totalCredit]));
        expect([...ap[0]!.rows, ...ap[1]!.rows]).toEqual(aAll.rows);
        // the account page: newest first, pages of 7 counted from the latest entry back
        const aw = await paymentAccountStatement(session, acct!.id, range);
        const an = await Promise.all([1, 2, 3].map((n) => paymentAccountStatement(session, acct!.id, { ...range, page: { page: n, size: 7, newest: true } })));
        expect(an.reverse().flatMap((x) => x.rows)).toEqual(aw.rows);
        expect(an.every((x) => x.total === 18 && x.closing === aw.closing && x.opening === aw.opening)).toBe(true);

        // the period is local days on the business clock: a payment at 23:30 UTC on 30 April is in May wherever the
        // business is ahead of UTC, and the walk and the SQL page agree on it
        const late = new Date("2033-04-30T23:30:00Z");
        const [lp] = await tx.insert(schema.payments).values({ businessId: bid, locationId: loc!.id, accountId: acct!.id, direction: "in", paymentMethodId: cash!.id, amount: "1", paidAt: late, createdBy: admin.id }).returning({ id: schema.payments.id });
        const inMay = localDay(late, business.timeZone || "Asia/Kolkata") >= range.from;
        const [lw, lpg] = [await paymentAccountStatement(session, acct!.id, range), await paymentAccountStatement(session, acct!.id, { ...range, page: { page: 1, size: 100 } })];
        expect(lw.rows.some((r) => r.id === lp!.id)).toBe(inMay);
        expect(lpg.rows).toEqual(lw.rows);
        expect([lpg.opening, lpg.closing, lpg.total]).toEqual([lw.opening, lw.closing, lw.rows.length]);

        // expense head paged in SQL: 130 expenses in the window, 5 before; pages of 100 = all of them with the running total
        const [cat] = await tx.insert(schema.expenseCategories).values({ businessId: bid, name: `${tag} rent` }).returning({ id: schema.expenseCategories.id });
        await tx.insert(schema.documents).values(Array.from({ length: 135 }, (_, i) => ({ ...doc(5000 + i, i < 5 ? "2033-04-15T06:00:00Z" : `2033-05-${String((i % 28) + 1).padStart(2, "0")}T06:00:00Z`, 5 + i), type: "expense", contactId: null, expenseCategoryId: cat!.id })));
        const eq_ = { kind: "expense" as const, id: cat!.id, from: range.from, to: range.to };
        const [e1, e2, eAll] = [await partyStatement({ ...eq_, page: 1 }), await partyStatement({ ...eq_, page: 2 }), await partyStatement({ ...eq_, all: true })];
        expect([e1.total, e1.rows.length, e2.rows.length, eAll.rows.length, e1.opening]).toEqual([130, 100, 30, 130, "35.00"]);
        expect([...e1.rows, ...e2.rows]).toEqual(eAll.rows);
        expect(eAll.rows.at(-1)!.balance).toBe(e1.closing);
        expect(e2.totalDebit).toBe(eAll.totalDebit);

        // the expense list's From / To are local days too: an expense at 23:30 UTC on 31 May is on 1 June in India
        const lateExp = new Date("2033-05-31T23:30:00Z");
        const [le] = await tx.insert(schema.documents).values({ ...doc(9000, lateExp.toISOString(), 77), type: "expense", contactId: null, expenseCategoryId: cat!.id }).returning({ id: schema.documents.id });
        const localJune = localDay(lateExp, business.timeZone || "Asia/Kolkata") >= "2033-06-01";
        const ids = async (from: string, to: string) => (await listExpenses(session, { categoryId: cat!.id, from, to, page: 1 })).rows.map((r) => r.d.id);
        expect((await ids("2033-06-01", "2033-06-01")).includes(le!.id)).toBe(localJune);
        expect((await ids("2033-05-31", "2033-05-31")).includes(le!.id)).toBe(!localJune);

        // party search: found by name and by the mobile's digits whatever the spacing, never capped by a preload
        const byName = await partyOptions(session, "customer", { q: `${tag} 129` });
        expect(byName.map((c) => c.id)).toContain(people[128]!.id);
        const byMobile = await partyOptions(session, "customer", { q: `90${String(stamp).slice(-4)}0130` });
        expect(byMobile.map((c) => c.id)).toEqual([people[129]!.id]);
        expect(byMobile[0]!.due).toBe("1300.00");
        expect((await partyOptions(session, "customer", { q: tag })).length).toBe(30); // a page, not all 130
        const pinned = await partyOptions(session, "supplier", { ids: [who], limit: 0 }); // the one on the form, whatever it is
        expect(pinned.map((c) => c.id)).toEqual([who]);

        // rental items & rates: paged, not cut at 60 — 70 rentable products come back across three pages
        const [unit] = await tx.select({ id: schema.units.id }).from(schema.units).where(eq(schema.units.businessId, bid)).limit(1);
        await tx.insert(schema.products).values(Array.from({ length: 70 }, (_, i) => ({ businessId: bid, name: `${tag} rent ${String(i).padStart(2, "0")}`, sku: `${tag}R${i}`, unitId: unit!.id, isRentable: true })));
        const rq = { q: `${tag} rent`, pageSize: 30 };
        const rp = [await rentalItems(session, { ...rq, page: 1 }), await rentalItems(session, { ...rq, page: 2 }), await rentalItems(session, { ...rq, page: 3 })];
        expect(rp.map((r) => r.rows.length)).toEqual([30, 30, 10]);
        expect(rp[0]!.total).toBe(70);
        expect(new Set(rp.flatMap((r) => r.rows.map((x) => x.id))).size).toBe(70);

        // POS: past 2,000 sellable items the catalogue is cut (complete: false); search, scan and restore ask the server
        const posProducts = await tx.insert(schema.products).values([...Array.from({ length: 2001 }, (_, i) => ({ businessId: bid, name: `${tag} pos ${String(i).padStart(4, "0")}`, sku: `${tag}P${i}`, unitId: unit!.id })),
          { businessId: bid, name: `zzz ${tag} last`, sku: `${tag}PZ`, unitId: unit!.id }]).returning({ id: schema.products.id });
        const posVars = await tx.insert(schema.variations).values(posProducts.map((pr, i) => ({ businessId: bid, productId: pr.id, sku: `${tag}V${i}`, sellPriceInc: "10", barcode: i === 2001 ? `B${stamp}` : null }))).returning({ id: schema.variations.id });
        const last = posVars.at(-1)!.id;
        const cat0 = await posCatalog(session, loc!.id);
        expect([cat0.complete, cat0.items.length]).toEqual([false, 2000]);
        expect(cat0.items.some((i) => i.variationId === last)).toBe(false);
        expect((await posItemsAction(loc!.id, { q: `zzz ${tag}` })).map((i) => i.variationId)).toEqual([last]);
        expect((await posItemsAction(loc!.id, { q: `B${stamp}` })).map((i) => i.variationId)).toEqual([last]); // a scan
        expect((await posItemsAction(loc!.id, { ids: [last, posVars[0]!.id] })).map((i) => i.variationId).sort()).toEqual([last, posVars[0]!.id].sort());
        expect((await posItemsAction(loc!.id, { q: `${tag} pos` })).length).toBe(40); // a page of matches, not all 2,001
        expect(await posItemsAction(loc!.id, { q: "z" })).toEqual([]);

        // POS orders panel: at most 100 open orders load, each carrying how many are open in all
        const before = (await pendingOrders(session, loc!.id))[0]?.openTotal ?? 0;
        await tx.insert(schema.documents).values(Array.from({ length: 105 }, (_, i) => ({ publicId: `po${stamp}${i}`, businessId: bid, locationId: loc!.id, type: "sales_order", status: "confirmed", docDate: new Date(), createdBy: admin.id, docNo: `PO${stamp}-${i}`, grandTotal: "10" })));
        const open = await pendingOrders(session, loc!.id);
        expect(open.length).toBe(100);
        expect(open.every((o) => o.openTotal === before + 105)).toBe(true);

        // POS customer search: a mobile stored with spaces is found by its digits, with or without the country code;
        // `%` and `_` are literal, not wildcards
        const d7 = String(stamp).slice(-7);
        const [spaced] = await tx.insert(schema.contacts).values({ businessId: bid, kind: "customer", displayName: `${tag} 100% club`, mobile: `+1 555 ${d7.slice(0, 3)} ${d7.slice(3)}` }).returning({ id: schema.contacts.id });
        const custIds = async (q: string) => (await searchCustomersAction(q)).map((c) => c.id);
        expect(await custIds(`555${d7}`)).toContain(spaced!.id);
        expect(await custIds(`1555${d7}`)).toContain(spaced!.id);
        expect(await custIds(`${d7.slice(0, 3)} ${d7.slice(3)}`)).toContain(spaced!.id);
        expect(await custIds(`${tag} 100%`)).toContain(spaced!.id);
        expect(await custIds(`${tag} 1_0`)).not.toContain(spaced!.id);

        // POS orders search on the server: finds an order the panel did not load, by bill no., customer mobile or item
        const [far] = await tx.insert(schema.documents).values({ publicId: `pof${stamp}`, businessId: bid, locationId: loc!.id, type: "sales_order", status: "confirmed", docDate: new Date(), createdBy: admin.id, docNo: `PF${stamp}`, grandTotal: "10", contactId: spaced!.id }).returning({ id: schema.documents.id });
        await tx.insert(schema.documentLines).values({ documentId: far!.id, lineNo: 1, productId: posProducts[0]!.id, variationId: posVars[0]!.id, quantity: "1", unitPriceExc: "10", lineTotal: "10" });
        const farIds = async (q: string) => (await pendingOrders(session, loc!.id, q)).map((o) => o.id);
        expect(await farIds(`PF${stamp}`)).toEqual([far!.id]);
        expect(await farIds(`555 ${d7}`)).toEqual([far!.id]);
        expect(await farIds(`${tag} pos 0000`)).toContain(far!.id);
        expect(await farIds(`PO${stamp}-10_`)).toEqual([]);

        // POS bills kept for later: the newest 30 load, each carrying how many are kept in all; a search finds an older one
        const parkedBefore = (await parkedSales(session, loc!.id))[0]?.total ?? 0;
        const kept = await tx.insert(schema.documents).values(Array.from({ length: 33 }, (_, i) => ({ publicId: `pk${stamp}${i}`, businessId: bid, locationId: loc!.id, type: "sale", status: "draft", docDate: new Date(), createdBy: admin.id, grandTotal: "10", contactId: i === 0 ? spaced!.id : null }))).returning({ id: schema.documents.id });
        const parkedNow = await parkedSales(session, loc!.id);
        expect(parkedNow.length).toBe(30);
        expect(parkedNow.every((p) => p.total === parkedBefore + 33)).toBe(true);
        expect(parkedNow.some((p) => p.id === kept[0]!.id)).toBe(false); // the oldest is past the 30
        expect((await parkedSales(session, loc!.id, `${tag} 100%`)).map((p) => p.id)).toEqual([kept[0]!.id]);
        expect((await parkedSales(session, loc!.id, `555${d7}`)).map((p) => p.id)).toEqual([kept[0]!.id]);

        // Parts to order: the list stops at its cap; the count and the shopping list cover every open part
        const [job] = await tx.insert(schema.repairJobs).values({ businessId: bid, locationId: loc!.id, jobNo: `RJ${stamp}`, contactId: spaced!.id, publicToken: `rj${stamp}`, createdBy: admin.id }).returning({ id: schema.repairJobs.id });
        const rs = { ...session, business: { ...business, enabledModules: { ...(business.enabledModules ?? {}), repair: true } } } as Session;
        const partsBefore = await openPartRequests(tx, rs, 1_000_000);
        await tx.insert(schema.repairPartRequests).values(Array.from({ length: 7 }, (_, i) => ({ businessId: bid, jobId: job!.id, name: `${tag} screen`, quantity: 2, requestedBy: admin.id, status: i < 6 ? "requested" as const : "ordered" as const })));
        const cut = await openPartRequests(tx, rs, 3);
        expect(cut.rows.length).toBe(3);
        expect(cut.total).toBe(partsBefore.total + 7);
        expect(cut.shopping.find((x) => x.name === `${tag} screen`)?.qty).toBe(12); // six still to order, two each
        expect((await openPartRequests(tx, session, 3)).total).toBe(0); // without the repair module nothing shows

        // Video evidence list: only the kinds of record the user may open are read, before the page cut —
        // with used devices off, 50 newer phone videos no longer push the repair videos off page 1
        const vids = await tx.insert(schema.videoEvidence).values([
          { businessId: bid, entity: "repair_job" as const, entityId: job!.id, stage: "intake", title: `${tag} repair`, provider: "storage" as const, recordedAt: new Date(Date.now() - 60_000) },
          ...Array.from({ length: 50 }, (_, i) => ({ businessId: bid, entity: "used_device" as const, entityId: 900000 + i, stage: "buy", title: `${tag} phone ${i}`, provider: "storage" as const, recordedAt: new Date() })),
        ]).returning({ id: schema.videoEvidence.id });
        const page1 = await recentVideos(tx, rs, 1);
        expect(page1.some((v) => v.id === vids[0]!.id)).toBe(true);
        expect(page1.some((v) => v.entity === "used_device")).toBe(false);

        // Lane stops: the customer search matches a spaced mobile by its digits; `%` and `_` are literal
        const ls = { ...session, business: { ...business, enabledModules: { ...(business.enabledModules ?? {}), lanes: true } } } as Session;
        h.session = ls;
        const laneIds = async (search: string) => { const r = await findLaneCustomers({ search, exclude: [] }); return r.ok ? r.data.map((c) => c.id) : [`error ${JSON.stringify(r)}`]; };
        expect(await laneIds(`555${d7}`)).toContain(spaced!.id);
        expect(await laneIds(`${tag} 100%`)).toContain(spaced!.id);
        expect(await laneIds(`${tag} 1_0`)).not.toContain(spaced!.id);
        h.session = session;

        // WhatsApp inbox: paging one chat at a time reaches every chat, including ones that share a last-message time
        // to the microsecond and ones with no message yet
        const [ch] = await tx.execute<{ id: number }>(sql`insert into wa_channels (public_id, business_id, provider, credentials_sealed) values (${`wc${stamp}`}, ${bid}, 'meta', 'x') returning id`);
        const same = "2026-11-30 10:00:00.123456+00";
        const chats = await tx.execute<{ id: number }>(sql`insert into wa_conversations (business_id, channel_id, wa_id, name, last_message_at) values
          (${bid}, ${ch!.id}, ${`91${d7}1`}, ${`${tag} chat a`}, ${same}::timestamptz), (${bid}, ${ch!.id}, ${`91${d7}2`}, ${`${tag} chat b`}, ${same}::timestamptz),
          (${bid}, ${ch!.id}, ${`91${d7}3`}, ${`${tag} chat c`}, ${"2026-11-30 10:00:00.123999+00"}::timestamptz), (${bid}, ${ch!.id}, ${`91${d7}4`}, ${`${tag} chat d`}, null) returning id`);
        const seenChats: number[] = []; let chatCursor: string | null = null;
        for (let i = 0; i < 10; i++) {
          const pg: Awaited<ReturnType<typeof listChats>> = await listChats(session, { q: `${tag} chat`, before: chatCursor, limit: 1 });
          seenChats.push(...pg.rows.map((r) => r.id)); chatCursor = pg.next; if (!chatCursor) break;
        }
        expect(seenChats.sort()).toEqual(chats.map((c) => Number(c.id)).sort());
        expect((await listChats(session, { q: `${tag} chat_` })).rows).toEqual([]); // `_` is literal

        // chat history: a message that arrived late with an earlier sent time is shown once when paging back
        const conv = Number(chats[0]!.id);
        await tx.execute(sql`insert into wa_messages (business_id, conversation_id, direction, source, type, body, sent_at) values
          (${bid}, ${conv}, 'in', 'customer', 'text', 'm1', now() - interval '3 minutes'), (${bid}, ${conv}, 'in', 'customer', 'text', 'm3', now() - interval '1 minute'),
          (${bid}, ${conv}, 'in', 'customer', 'text', 'm2', now() - interval '2 minutes')`);
        const bodies: string[] = []; let older: number | null = null;
        for (let i = 0; i < 5; i++) {
          const r: Awaited<ReturnType<typeof readChat>> = await readChat(session, conv, { before: older, limit: 1 });
          bodies.unshift(...r.messages.map((x) => String(x.body))); if (!r.more) break; older = r.messages[0]!.id;
        }
        expect(bodies).toEqual(["m1", "m2", "m3"]);

        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  });
});
