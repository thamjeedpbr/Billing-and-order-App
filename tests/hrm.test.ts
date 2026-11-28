import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import type { Session } from "../src/lib/auth/session";
import { DEFAULT_ROLES, PERMISSION_KEYS } from "../src/lib/auth/permissions";
import { MODULE_REGISTRY, moduleOfPermission } from "../src/lib/modules/registry";
import { addMonths, defaultDocumentTypes, stageOf, hrAlerts, saveProfileTx, saveDocumentTx, removeDocumentTx, saveReminderTx, doneReminderTx, hrDigestTx, digestMail } from "../src/lib/services/hrm";
import { dueWords } from "../src/lib/hrm-labels";
import { localDay } from "../src/lib/dates";

/**
 * docs/32 — Staff & HR (H0 + H1): staff without a sign-in, HR profile, papers with expiry and renewal, reminders, the
 * alert list and the daily digest. Pure rules first; then the services in one rolled-back transaction.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

describe("HR rules", () => {
  it("adds months keeping the day, clamped to the month's end", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-11-15", 3)).toBe("2027-02-15");
    expect(addMonths("2026-03-31", 12)).toBe("2027-03-31");
  });
  it("words for a date", () => {
    expect(dueWords({ kind: "document", daysLeft: -3 })).toBe("expired 3 days ago");
    expect(dueWords({ kind: "document", daysLeft: 0 })).toBe("expires today");
    expect(dueWords({ kind: "document", daysLeft: 1 })).toBe("expires in 1 day");
    expect(dueWords({ kind: "reminder", daysLeft: -1 })).toBe("overdue by 1 day");
    expect(dueWords({ kind: "contract", daysLeft: 12 })).toBe("ends in 12 days");
    expect(dueWords({ kind: "missing", daysLeft: null })).toBe("missing");
  });
  it("digest stages: 30 days, 7 days, expired / today; never upcoming or missing", () => {
    expect(stageOf({ daysLeft: 25, severity: "due" })).toBe("30");
    expect(stageOf({ daysLeft: 7, severity: "due" })).toBe("7");
    expect(stageOf({ daysLeft: 0, severity: "due" })).toBe("0");
    expect(stageOf({ daysLeft: -4, severity: "expired" })).toBe("0");
    expect(stageOf({ daysLeft: 60, severity: "upcoming" })).toBeNull();
    expect(stageOf({ daysLeft: null, severity: "missing" })).toBeNull();
  });
  it("paper types by country: Saudi gets Iqama, UAE Emirates ID, India Aadhaar", () => {
    expect(defaultDocumentTypes("SA").map((t) => t[0])).toContain("Iqama");
    expect(defaultDocumentTypes("AE").map((t) => t[0])).toContain("Emirates ID");
    expect(defaultDocumentTypes("IN")[0]![0]).toBe("Aadhaar");
    expect(defaultDocumentTypes("US").map((t) => t[0])).toContain("Passport");
  });
  it("the hrm module and its keys are registered; Manager doesn't see bank details", () => {
    expect(MODULE_REGISTRY.some((m) => m.key === "hrm")).toBe(true);
    for (const k of ["hrm.view", "hrm.manage", "hrm.pay_details", "hrm.settings", "hrm.reminders.notify"]) { expect(PERMISSION_KEYS.has(k)).toBe(true); expect(moduleOfPermission(k)).toBe("hrm"); }
    expect(DEFAULT_ROLES.Manager!("hrm.manage")).toBe(true);
    expect(DEFAULT_ROLES.Manager!("hrm.pay_details")).toBe(false);
    expect(DEFAULT_ROLES.Accountant!("hrm.pay_details")).toBe(true);
    expect(DEFAULT_ROLES.Cashier!("hrm.view")).toBe(false);
  });
  it("the digest mail names each person and paper", () => {
    const m = digestMail("Shop & Co", [{ kind: "document", refId: 1, userId: 2, name: "Ravi", title: "Iqama", detail: "2345", dueOn: "2026-12-01", daysLeft: -2, lead: 30, severity: "expired", notified: {} }], "https://x.test");
    expect(m.subject).toMatch(/1 expired/);
    expect(m.text).toContain("Ravi — Iqama (2345): expired 2 days ago");
    expect(m.html).toContain("Shop &amp; Co");
  });
});

run("HR against the database", () => {
  it("a staff member without a sign-in, their profile, papers, renewal, reminders, alerts and digest", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id;
        const admin = (await tx.select().from(schema.users).where(eq(schema.users.businessId, bid)).limit(1))[0]!;
        const loc = (await tx.select().from(schema.locations).where(eq(schema.locations.businessId, bid)).limit(1))[0]!;
        const keys = ["hrm.view", "hrm.manage", "hrm.pay_details", "expense.create", "expense.pay", "location.access_all"];
        const session = { user: admin, business: { ...business, enabledModules: { ...(business.enabledModules as object), hrm: true } }, permissions: new Set(keys), denied: new Set<string>(), locationIds: [loc.id] } as unknown as Session;
        const t = localDay(new Date(), business.timeZone);
        const plus = (n: number) => { const d = new Date(`${t}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

        // H0: a person with no Auth account at all
        const [helper] = await tx.insert(schema.users).values({ businessId: bid, username: `hrm.test.${Date.now()}`, firstName: "Ravi", lastName: "Kumar", allowLogin: false, defaultLocationId: loc.id }).returning();
        expect(helper!.authUserId).toBeNull();

        // paper types (as ensureHrDefaults would seed them for this test business)
        const [iqama] = await tx.insert(schema.hrDocumentTypes).values({ businessId: bid, name: "Iqama T", remindDays: 30, isRequired: true }).returning();
        const [passport] = await tx.insert(schema.hrDocumentTypes).values({ businessId: bid, name: "Passport T", remindDays: 90, isRequired: true }).returning();
        await tx.update(schema.hrDocumentTypes).set({ isRequired: false }).where(and(eq(schema.hrDocumentTypes.businessId, bid), sql`id not in (${iqama!.id}, ${passport!.id})`));

        // profile: code from the series, designation typed in becomes a list entry
        const base = { userId: helper!.id, employeeCode: null, designation: "Cutter T", department: null, locationId: loc.id, employmentType: "temporary" as const, joinedOn: plus(-400), probationEndsOn: null, contractEndsOn: plus(20),
          status: "active" as const, leftOn: null, leavingReason: null, dateOfBirth: null, gender: null, nationality: "IN", address: null, emergencyName: null, emergencyPhone: null, notes: null, bankAccountNo: "12345" };
        const p = await saveProfileTx(tx as never, session, base);
        expect(p.employeeCode).toMatch(/^EMP-/);
        const [prof] = await tx.select().from(schema.staffProfiles).where(eq(schema.staffProfiles.userId, helper!.id));
        expect(prof!.bankAccountNo).toBe("12345");
        expect((await tx.select().from(schema.hrDesignations).where(and(eq(schema.hrDesignations.businessId, bid), eq(schema.hrDesignations.name, "Cutter T")))).length).toBe(1);
        await expect(saveProfileTx(tx as never, session, { ...base, contractEndsOn: plus(-500) })).rejects.toThrow(/before the joining date/);

        // alerts: both required papers missing + the contract ending in 20 days
        let alerts = (await hrAlerts(tx as never, bid, t, { userId: helper!.id })).filter((a) => a.severity !== "upcoming");
        expect(alerts.filter((a) => a.kind === "missing").map((a) => a.title).sort()).toEqual(["Iqama T", "Passport T"]);
        expect(alerts.find((a) => a.kind === "contract")).toMatchObject({ daysLeft: 20, severity: "due" });

        // an iqama expiring in 10 days (inside its 30-day lead) and a passport valid for 2 years (not an alert)
        const iq = await saveDocumentTx(tx as never, session, { userId: helper!.id, documentTypeId: iqama!.id, number: "2345678901", issuedOn: plus(-355), expiresOn: plus(10), issuedBy: null, remindDays: null, notes: null });
        await saveDocumentTx(tx as never, session, { userId: helper!.id, documentTypeId: passport!.id, number: "P1", issuedOn: null, expiresOn: plus(730), issuedBy: null, remindDays: null, notes: null });
        await expect(saveDocumentTx(tx as never, session, { userId: helper!.id, documentTypeId: passport!.id, number: "P2", issuedOn: null, expiresOn: null, issuedBy: null, remindDays: null, notes: null })).rejects.toThrow(/expire/);
        alerts = (await hrAlerts(tx as never, bid, t, { userId: helper!.id })).filter((a) => a.severity !== "upcoming");
        expect(alerts.some((a) => a.kind === "missing")).toBe(false);
        expect(alerts.find((a) => a.kind === "document")).toMatchObject({ title: "Iqama T", detail: "2345678901", daysLeft: 10, severity: "due" });
        // the 90-day window also shows... nothing more (the passport is 2 years out)
        expect((await hrAlerts(tx as never, bid, t, { userId: helper!.id, horizon: 90 })).filter((a) => a.kind === "document").length).toBe(1);

        // digest: the iqama (stage 30) and the contract (stage 30) go out once, to the Admin with an email
        await tx.update(schema.users).set({ email: "owner@test.local", allowLogin: true }).where(eq(schema.users.id, admin.id));
        const d1 = await hrDigestTx(tx as never, { id: bid, timeZone: business.timeZone });
        expect(d1.to.some((r) => r.email === "owner@test.local")).toBe(true);
        expect(d1.alerts.filter((a) => a.userId === helper!.id).map((a) => a.kind).sort()).toEqual(["contract", "document"]);
        const d2 = await hrDigestTx(tx as never, { id: bid, timeZone: business.timeZone });
        expect(d2.alerts.filter((a) => a.userId === helper!.id)).toEqual([]);

        // renew the iqama with a fee paid in cash: old one kept as history, a paid expense "for" Ravi
        const [cash] = await tx.select().from(schema.paymentMethods).where(and(eq(schema.paymentMethods.businessId, bid), eq(schema.paymentMethods.kind, "cash"))).limit(1);
        const renewed = await saveDocumentTx(tx as never, session, { userId: helper!.id, documentTypeId: iqama!.id, renewOfId: iq.id, number: "2345678901", issuedOn: t, expiresOn: plus(365), issuedBy: null, remindDays: null, notes: null,
          fee: cash ? { amount: 650, categoryId: null, paymentMethodId: cash.id, accountId: null, locationId: loc.id } : null });
        expect(renewed.renewed).toBe(true);
        const papers = await tx.select().from(schema.staffDocuments).where(eq(schema.staffDocuments.userId, helper!.id));
        expect(papers.find((x) => x.id === iq.id)).toMatchObject({ status: "replaced", replacedById: renewed.id });
        if (cash) {
          const [exp] = await tx.select().from(schema.documents).where(eq(schema.documents.id, renewed.expenseDocumentId!));
          expect(exp).toMatchObject({ type: "expense", expenseForUserId: helper!.id });
          expect(Number(exp!.grandTotal)).toBe(650);
          expect(Number(exp!.paidTotal)).toBe(650);
        }
        expect((await hrAlerts(tx as never, bid, t, { userId: helper!.id })).some((a) => a.kind === "document")).toBe(false);
        // removing the renewal by mistake brings the old one back
        await removeDocumentTx(tx as never, session, renewed.id);
        expect((await tx.select().from(schema.staffDocuments).where(eq(schema.staffDocuments.id, iq.id)))[0]!.status).toBe("current");

        // a repeating reminder moves on from its own due date; a one-off closes
        const r1 = await saveReminderTx(tx as never, session, null, { userId: helper!.id, title: "Medical test", dueOn: plus(3), remindDays: 7, repeatMonths: 12, notes: null });
        expect((await hrAlerts(tx as never, bid, t, { userId: helper!.id })).find((a) => a.kind === "reminder")).toMatchObject({ title: "Medical test", daysLeft: 3 });
        const done = await doneReminderTx(tx as never, session, r1.id);
        expect(done.nextDueOn).toBe(addMonths(plus(3), 12));
        const r2 = await saveReminderTx(tx as never, session, null, { userId: null, title: "Renew shop licence", dueOn: plus(1), remindDays: 7, repeatMonths: null, notes: null });
        expect((await doneReminderTx(tx as never, session, r2.id)).nextDueOn).toBeNull();
        await expect(doneReminderTx(tx as never, session, r2.id)).rejects.toThrow(/already done/);

        // leaving: they're switched off and drop out of the alerts; you can't mark yourself
        await saveProfileTx(tx as never, session, { ...base, status: "resigned", leftOn: t, leavingReason: "Went home" });
        expect((await tx.select({ a: schema.users.isActive }).from(schema.users).where(eq(schema.users.id, helper!.id)))[0]!.a).toBe(false);
        expect(await hrAlerts(tx as never, bid, t, { userId: helper!.id })).toEqual([]);
        await expect(saveProfileTx(tx as never, session, { ...base, userId: admin.id, status: "resigned", leftOn: t })).rejects.toThrow(/yourself|only active Admin/);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  });
});
