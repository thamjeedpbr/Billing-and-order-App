import { describe, expect, it } from "vitest";
import { choosePc, differences, offlineChecks, type CheckPc, type OfflineFacts } from "@/lib/platform/offline-check";
import { countsWanted, pcCheckSchema, type Counts, type PcCheck } from "@/lib/sync/pc-check";

const now = Date.now(), at = new Date(now), hoursAgo = (h: number) => new Date(now - h * 3600_000);
const U = "11111111-1111-4111-8111-111111111111";
const one = { n: 1, total: "10" };
const counts = (o: Partial<Counts> = {}): Counts => ({ documents: one, payments: one, stock_movements: one, journal_lines: one, contacts: { n: 1, total: null }, products: { n: 1, total: null }, ...o });
const detail = (o: Partial<PcCheck> = {}): PcCheck => ({ caughtUp: true, held: 0, refused: 0, reviews: 0, signedIn: [U], lastBackupAt: at.toISOString(), backupPlaces: 1, counted: { at: at.toISOString(), pc: counts(), web: counts() }, ...o });
const pc = (o: Partial<CheckPc> = {}): CheckPc => ({ id: 1, name: "Shop", nodeCode: "S1", revokedAt: null, syncAt: at, syncPending: false, syncReportAt: at, isHub: true, syncDetail: detail(), checkWantedAt: null, appVersion: "1.0.0", ...o });
const facts = (o: Partial<OfflineFacts> = {}): OfflineFacts => ({ pcs: [pc()], chosenId: null, shops: 1, users: [{ uid: U, name: "Asha" }], direct: false, zatca: { on: false, waiting: 0 }, uaeEinvoicing: false, online: { store: false, whatsapp: false, ai: 0 }, files: 0, offlineDays: 365, payments: { on: false, open: 0 }, closing: null, web: { held: 0, refused: 0 }, ...o });
const blocks = (f: OfflineFacts) => offlineChecks(f, now).checks.filter((c) => c.level === "block").map((c) => c.key);
const warns = (f: OfflineFacts) => offlineChecks(f, now).checks.filter((c) => c.level === "warn").map((c) => c.key);

describe("check for offline (docs/40 §3)", () => {
  it("nothing blocks a synced, matching shop PC; what always changes is still said", () => {
    expect(offlineChecks(facts(), now).ready).toBe(true);
    expect(warns(facts())).toEqual(["website", "back", "licence"]);
  });
  it("no PC with a copy", () => {
    expect(blocks(facts({ pcs: [] }))).toEqual(["pc"]);
    expect(blocks(facts({ pcs: [pc({ syncAt: null })], direct: true }))).toEqual(["pc"]);
  });
  it.each([
    ["not heard from", { syncAt: hoursAgo(3), syncReportAt: hoursAgo(3) }, "online"],
    ["still sending", { syncPending: true }, "sent"],
    ["an old app", { syncDetail: null }, "report"],
    ["not received everything", { syncDetail: detail({ caughtUp: false }) }, "received"],
    ["a held row", { syncDetail: detail({ held: 1 }) }, "stuck"],
    ["a refused row", { syncDetail: detail({ refused: 1 }) }, "stuck"],
    ["never counted", { syncDetail: detail({ counted: undefined }) }, "counts"],
    ["an old count", { syncDetail: detail({ counted: { at: hoursAgo(2).toISOString(), pc: counts(), web: counts() } }) }, "counts"],
    ["a count under way", { checkWantedAt: new Date(now + 1000) }, "counts"],
    ["a different total", { syncDetail: detail({ counted: { at: at.toISOString(), pc: counts(), web: counts({ payments: { n: 1, total: "11" } }) } }) }, "counts"],
  ] as const)("blocks: %s", (_, o, key) => expect(blocks(facts({ pcs: [pc(o as Partial<CheckPc>)] }))).toEqual([key]));

  it("other copies, setup D and e-invoicing block", () => {
    expect(blocks(facts({ pcs: [pc(), pc({ id: 2, nodeCode: "S2", isHub: false })] }))).toEqual(["others"]);
    expect(blocks(facts({ pcs: [pc(), pc({ id: 2, nodeCode: "S2", syncAt: null })], direct: true }))).toEqual(["direct"]);
    expect(warns(facts({ direct: true }))).toContain("direct");
    expect(blocks(facts({ web: { held: 0, refused: 1 } }))).toEqual(["web"]);
    // a counter is no copy; heard from again it is one
    const was = pc({ id: 2, nodeCode: "S2", counterAt: at, lastSeenAt: at });
    expect(blocks(facts({ pcs: [pc(), was] }))).toEqual([]);
    expect(blocks(facts({ pcs: [pc({ isHub: false }), was] }))).toEqual(["share"]);
    expect(blocks(facts({ pcs: [pc(), { ...was, lastSeenAt: new Date(now + 1000) }] }))).toEqual(["others"]);
    expect(blocks(facts({ zatca: { on: true, waiting: 2 }, uaeEinvoicing: true }))).toEqual(["zatca", "uae"]);
  });
  it("warns about users, backups, shops, files and online features", () => {
    expect(warns(facts({ shops: 2, files: 3, users: [{ uid: U, name: "Asha" }, { uid: "x", name: "Ravi" }], online: { store: true, whatsapp: false, ai: 1 }, pcs: [pc({ syncDetail: detail({ backupPlaces: 0 }) })] })))
      .toEqual(["users", "backup", "website", "shops", "features", "files", "back", "licence"]);
  });
  it("online payments block until they are off and finished", () => {
    expect(blocks(facts({ payments: { on: true, open: 1 } }))).toEqual(["payments"]);
    expect(blocks(facts({ payments: { on: false, open: 1 } }))).toEqual(["payments"]);
  });
  describe("once the website is closed (docs/40 §4.3)", () => {
    const closing = { at: hoursAgo(0.5), settled: true, unread: false, backupBefore: hoursAgo(5).toISOString() };
    const f = (c: Partial<typeof closing> | { at: null } = {}, p: Partial<CheckPc> = {}, o: Partial<OfflineFacts> = {}) => facts({ chosenId: 1, closing: { ...closing, ...c } as OfflineFacts["closing"], pcs: [pc(p)], ...o });
    it("passes with a report, a count and a backup made since", () => expect(offlineChecks(f(), now).ready).toBe(true));
    it.each([
      ["the closing itself failed", f({ at: null }), "closed"],
      ["a save still running", f({ settled: false }), "closed"],
      ["the PC has not read it all", f({ unread: true }), "received"],
      ["no report since", f({}, { syncReportAt: hoursAgo(0.7), syncAt: hoursAgo(0.7) }), "online"],
      ["counted before closing", f({}, { syncDetail: detail({ counted: { at: hoursAgo(0.7).toISOString(), pc: counts(), web: counts() } }) }), "counts"],
      ["no new backup", f({ backupBefore: at.toISOString() }), "backup"],
      ["the chosen PC is gone", f({}, {}, { chosenId: 9 }), "pc"],
    ])("blocks: %s", (_, x, key) => expect(blocks(x)).toContain(key));
  });
  it("keeps the data on the asked PC, else the shop PC", () => {
    const pcs = [pc({ id: 2, isHub: false }), pc({ id: 1 })];
    expect(choosePc(pcs, null, now)?.id).toBe(1);
    expect(choosePc(pcs, 2, now)?.id).toBe(2);
    expect(choosePc(pcs, 99, now)?.id).toBe(1);
  });
  it("finds differences, and knows when a count is owed", () => {
    expect(differences(detail({ counted: { at: at.toISOString(), pc: counts(), web: counts({ contacts: { n: 2, total: null } }) } })).map((d) => d.key)).toEqual(["contacts"]);
    expect(countsWanted(null, null)).toBe(false);
    expect(countsWanted(at, null)).toBe(true);
    expect(countsWanted(hoursAgo(1), detail())).toBe(false);
  });
  it("refuses a malformed report", () => {
    const { counted: _c, ...ok } = detail();
    expect(pcCheckSchema.safeParse({ ...ok, counts: counts() }).success).toBe(true);
    expect(pcCheckSchema.safeParse({ ...ok, counts: counts({ payments: { n: 1, total: "1; drop" } }) }).success).toBe(false);
    expect(pcCheckSchema.safeParse({ ...ok, held: -1 }).success).toBe(false);
  });
});
