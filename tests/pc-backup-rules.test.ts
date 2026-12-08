import { describe, expect, it } from "vitest";
import { backupDue, copiesToDelete, copyKey, isOffline, lastTimeAt, nextTimeAt, retryAfterMinutes, supabaseEndpoint, supabaseProjectUrl } from "@/lib/desktop/pc-backup-rules";
import { hubAlerts } from "@/lib/desktop/hub-checks";

/** docs/38 — a shop PC's backups copied off the PC: when, retries, what is kept. */
const TZ = "Asia/Riyadh"; // UTC+3, no DST
const at = (iso: string) => new Date(iso);

describe("when a PC backs up", () => {
  it("no time set: once a day (20 h since the last)", () => {
    expect(backupDue({ times: [], timeZone: TZ, last: null, now: at("2026-12-08T10:00:00Z") })).toBe(true);
    expect(backupDue({ times: [], timeZone: TZ, last: at("2026-12-08T00:00:00Z"), now: at("2026-12-08T10:00:00Z") })).toBe(false);
    expect(backupDue({ times: [], timeZone: TZ, last: at("2026-12-07T13:00:00Z"), now: at("2026-12-08T10:00:00Z") })).toBe(true);
  });

  it("at a set time in the shop's time zone, once", () => {
    // 20:00 Riyadh = 17:00 UTC
    const before = at("2026-12-08T16:59:00Z"), after = at("2026-12-08T17:01:00Z");
    const lastNight = at("2026-12-07T17:00:30Z");
    expect(backupDue({ times: ["20:00"], timeZone: TZ, last: lastNight, now: before })).toBe(false);
    expect(backupDue({ times: ["20:00"], timeZone: TZ, last: lastNight, now: after })).toBe(true);
    expect(backupDue({ times: ["20:00"], timeZone: TZ, last: at("2026-12-08T17:00:40Z"), now: at("2026-12-08T17:10:00Z") })).toBe(false);
  });

  it("a PC that was off at the time backs up when it starts", () => {
    // off from 18:00 to the next morning 09:00 Riyadh: the 20:00 backup was missed
    expect(backupDue({ times: ["20:00"], timeZone: TZ, last: at("2026-12-07T15:00:00Z"), now: at("2026-12-08T06:00:00Z") })).toBe(true);
  });

  it("two times a day", () => {
    const last = at("2026-12-08T10:01:00Z"); // after 13:00 Riyadh
    expect(backupDue({ times: ["13:00", "20:00"], timeZone: TZ, last, now: at("2026-12-08T16:00:00Z") })).toBe(false);
    expect(backupDue({ times: ["13:00", "20:00"], timeZone: TZ, last, now: at("2026-12-08T17:05:00Z") })).toBe(true);
  });

  it("the next time", () => {
    expect(nextTimeAt(at("2026-12-08T16:00:00Z"), ["20:00", "13:00"], TZ)?.toISOString()).toBe("2026-12-08T17:00:00.000Z");
    expect(nextTimeAt(at("2026-12-08T18:00:00Z"), ["20:00", "13:00"], TZ)?.toISOString()).toBe("2026-12-09T10:00:00.000Z");
    expect(nextTimeAt(at("2026-12-08T18:00:00Z"), [], TZ)).toBeNull();
    expect(lastTimeAt(at("2026-12-08T16:00:00Z"), "20:00", TZ).toISOString()).toBe("2026-12-07T17:00:00.000Z");
  });
});

describe("copies that can't go", () => {
  it("no internet: tried again in 5, 15, 30, then every 60 minutes", () => {
    expect([1, 2, 3, 4, 9].map((n) => retryAfterMinutes(n, true))).toEqual([5, 15, 30, 60, 60]);
    expect(retryAfterMinutes(1, false)).toBe(60);
  });

  it("tells 'no internet' from 'the place said no'", () => {
    expect(isOffline(Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }))).toBe(true);
    expect(isOffline(Object.assign(new Error("x"), { name: "TimeoutError" }))).toBe(true);
    expect(isOffline({ code: "ECONNREFUSED" })).toBe(true);
    expect(isOffline(new Error("upload failed: 403 AccessDenied — Access Denied"))).toBe(false);
    expect(isOffline(new Error("upload failed: 404 NoSuchBucket"))).toBe(false);
  });

  it("a locked copy's name says so", () => {
    expect(copyKey("billing-2026-12-08-20-00.backup.gz", false)).toBe("billing-2026-12-08-20-00.backup.gz");
    expect(copyKey("billing-2026-12-08-20-00.backup.gz", true)).toBe("billing-2026-12-08-20-00.backup.gz.locked");
  });
});

describe("what a place keeps", () => {
  const now = at("2026-12-08T12:00:00Z");
  const day = (n: number, id = n) => ({ id, madeAt: new Date(now.getTime() - n * 86_400_000) });

  it("keep-days, plus the first copy of each month, and always the newest", () => {
    // daily copies for 100 days
    const copies = Array.from({ length: 100 }, (_, i) => day(i + 1));
    const drop = new Set(copiesToDelete(copies, 30, 3, TZ, now));
    expect(copies.filter((c) => !drop.has(c.id)).length).toBeGreaterThanOrEqual(30);
    for (let d = 1; d <= 30; d++) expect(drop.has(d)).toBe(false);
    // first of November (Riyadh) is kept as a monthly copy, a mid-November one is not
    const nov1 = copies.find((c) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(c.madeAt) === "2026-11-01")!;
    expect(drop.has(nov1.id)).toBe(false);
    const nov15 = copies.find((c) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(c.madeAt) === "2026-11-15")!;
    expect(drop.has(nov15.id)).toBe(false); // 23 days ago: inside keep-days
    expect(drop.has(60)).toBe(true);
  });

  it("no monthly copies: only keep-days, but never the newest", () => {
    expect(copiesToDelete([day(90, 1)], 30, 0, TZ, now)).toEqual([]);
    expect(copiesToDelete([day(90, 1), day(80, 2)], 30, 0, TZ, now)).toEqual([1]);
  });
});

describe("Supabase", () => {
  it("the project's address gives its Storage S3 endpoint", () => {
    expect(supabaseEndpoint("https://abcd1234.supabase.co")).toBe("https://abcd1234.supabase.co/storage/v1/s3");
    expect(supabaseEndpoint(" https://ABCD1234.supabase.co/ ")).toBe("https://abcd1234.supabase.co/storage/v1/s3");
    expect(supabaseEndpoint("http://abcd1234.supabase.co")).toBeNull();
    expect(supabaseEndpoint("https://example.com")).toBeNull();
    expect(supabaseProjectUrl("https://abcd1234.supabase.co/storage/v1/s3")).toBe("https://abcd1234.supabase.co");
  });
});

describe("Shop PC alert", () => {
  const n = { at: Date.now(), cpuPct: 5, cores: 4, memUsed: 1, memTotal: 10, diskFree: 100 * 1024 ** 3, diskTotal: 200 * 1024 ** 3, devicesOnline: 1, appRss: 1, dbBytes: 1, dbConnections: 1, dbMaxConnections: 10, pc: null } as never;
  const probe = { lastBackupAt: Date.now() - 3_600_000, backupDir: "/x", otherHubs: [], sleepMinutes: 0 } as never;
  const sync = { on: false, ok: null, at: null, waiting: 0, error: null, conflicts: 0 };
  it("no copy off the PC in 2 days", () => {
    expect(hubAlerts(n, probe, sync, 0, Date.now(), { places: 1, lastOkAt: Date.now() - 3 * 86_400_000 }).map((a) => a.title)).toEqual(["No copy has left this PC in 2 days."]);
    expect(hubAlerts(n, probe, sync, 0, Date.now(), { places: 1, lastOkAt: Date.now() - 3_600_000 })).toEqual([]);
    expect(hubAlerts(n, probe, sync, 0, Date.now(), { places: 0, lastOkAt: null })).toEqual([]);
  });
});
