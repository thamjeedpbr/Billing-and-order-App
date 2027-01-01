import { readdirSync, readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { returnChecks, type ReturnFacts, type ReturnPc } from "@/lib/platform/offline-return";
import type { PcCheck } from "@/lib/sync/pc-check";

const now = Date.parse("2026-12-16T10:00:00Z"), ago = (h: number) => new Date(now - h * 3600_000);
const counts = (n = 5) => ({ documents: { n, total: "10" }, payments: { n, total: "10" }, stock_movements: { n, total: "1" }, journal_lines: { n, total: "20" }, contacts: { n, total: null }, products: { n, total: null } });
const detail = (o: Partial<PcCheck> = {}): PcCheck => ({ caughtUp: true, held: 0, refused: 0, reviews: 0, signedIn: [], lastBackupAt: null, backupPlaces: 0, counted: { at: ago(0.1).toISOString(), pc: counts(), web: counts() }, ...o });
const pc = (o: Partial<ReturnPc> = {}): ReturnPc => ({ id: 1, name: "Shop PC", nodeCode: "S1", revokedAt: null, appVersion: "1", syncAt: ago(0.1), syncPending: false, syncReportAt: ago(0.1), isHub: true, checkWantedAt: ago(1), lastSeenAt: ago(0.1), syncDetail: detail(), ...o });
const going = { at: ago(1), preparing: false, held: 0, refused: 0, newestBill: ago(2), noLogin: [], files: 0 };
const facts = (o: Partial<ReturnFacts> = {}, g: Partial<typeof going> | null = {}): ReturnFacts => ({ pcs: [pc()], chosenId: 1, canWrite: true, finishedAt: ago(2000), started: g && { ...going, ...g }, ...o });
const at = (level: string, f: ReturnFacts) => returnChecks(f, now).checks.filter((c) => c.level === level).map((c) => c.key);

describe("go back online: the checks (docs/40 §6)", () => {
  it("can start with a registered PC and a running plan, and picks the one last heard from", () => {
    expect(returnChecks(facts({}, null), now).ready).toBe(true);
    expect(returnChecks(facts({ chosenId: null, pcs: [pc({ id: 1, lastSeenAt: ago(900) }), pc({ id: 2 })] }, null), now).pc?.id).toBe(2);
    expect(at("block", facts({ pcs: [] }, null))).toEqual(["pc"]);
    expect(at("block", facts({ canWrite: false }, null))).toEqual(["plan"]);
    expect(at("warn", facts({ pcs: [pc({ lastSeenAt: ago(48) })] }, null))).toContain("seen");
  });
  it("opens only when everything arrived after the start", () => expect(returnChecks(facts(), now).ready).toBe(true));
  it.each([
    ["the PC gone", facts({ pcs: [pc({ id: 2 })] }), "pc"],
    ["getting ready failed", facts({}, { preparing: true }), "ready"],
    ["an old report", facts({ pcs: [pc({ syncReportAt: ago(5) })] }), "online"],
    ["still sending", facts({ pcs: [pc({ syncPending: true })] }), "sent"],
    ["changes missed", facts({ pcs: [pc({ syncDetail: detail({ caughtUp: false }) })] }), "received"],
    ["rows waiting here", facts({}, { held: 1 }), "held"],
    ["an old count", facts({ pcs: [pc({ syncDetail: detail({ counted: { at: ago(3).toISOString(), pc: counts(), web: counts() } }) })] }), "counts"],
    ["different counts", facts({ pcs: [pc({ syncDetail: detail({ counted: { at: ago(0.1).toISOString(), pc: counts(), web: counts(4) } }) })] }), "counts"],
  ])("waits: %s", (_, f, key) => expect(at("block", f)).toContain(key));
  it("lets a person open with refused changes, and says when the PC holds an old backup", () => {
    const f = facts({ pcs: [pc({ syncDetail: detail({ counted: { at: ago(0.1).toISOString(), pc: counts(), web: counts(4) } }) })] }, { refused: 1 });
    expect(returnChecks(f, now).ready).toBe(true);
    expect(at("warn", f)).toEqual(expect.arrayContaining(["stuck", "counts"]));
    expect(at("warn", facts({}, { newestBill: ago(3000) }))).toEqual(["newest"]);
  });
});

it("a migration that changes rows also runs while a company is closed here (docs/40 §12)", () => {
  // drizzle-kit runs them without app.sync_apply: one closed company in the shared database would stop the whole update
  for (const f of readdirSync("drizzle").filter((x) => /^\d{4}_.*\.sql$/.test(x) && x >= "0102")) {
    const text = readFileSync(`drizzle/${f}`, "utf8");
    if (/^\s*(update|delete\s+from|insert\s+into)\s/im.test(text)) expect(text, `${f}: start it with  select set_config('app.sync_apply', 'on', true);--> statement-breakpoint`).toMatch(/^\s*select set_config\('app\.sync_apply', 'on', true\)/i);
  }
});
