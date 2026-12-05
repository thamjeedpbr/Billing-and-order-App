import { describe, it, expect } from "vitest";
import { approvalCode, clientIp, deviceCred, newCred } from "../src/lib/desktop/hub-id";
import { hubAlerts, networkChecks, type SyncInfo } from "../src/lib/desktop/hub-checks";
import type { HubNow, HubProbe } from "../src/lib/desktop/hub";

// docs/18 §7h — the shop PC dashboard: how devices say who they are, and what Health / Network warn about.

const KEY = "ABCDEFGHJKLMNPQRSTUV", SECRET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

describe("device identity", () => {
  it("reads the desktop app's header first", () => {
    const h = new Headers({ "x-bo-device": `${KEY}.${SECRET}`, "x-bo-device-name": "COUNTER-3", "x-bo-app": "0.2.5", "user-agent": `x BoDevice/ZZZZZZZZZZZZZZZZZZZZ.${SECRET}` });
    expect(deviceCred(h, `QQQQQQQQQQQQQQQQQQQQ.${SECRET}`)).toEqual({ key: KEY, secret: SECRET, via: "desktop", name: "COUNTER-3", kind: "pc", app: "0.2.5" });
  });
  it("reads the Android app's user agent, with its name", () => {
    const h = new Headers({ "user-agent": `Mozilla/5.0 (Linux; Android 14) Chrome/120 BillingOrdersTablet/1.8.0 BoDevice/${KEY}.${SECRET} BoName/Galaxy%20Tab%20A` });
    expect(deviceCred(h, null)).toEqual({ key: KEY, secret: SECRET, via: "android", name: "Galaxy Tab A", kind: "tablet", app: "1.8.0" });
  });
  it("falls back to the browser cookie, and refuses junk", () => {
    expect(deviceCred(new Headers(), `${KEY}.${SECRET}`)?.via).toBe("cookie");
    expect(deviceCred(new Headers({ "x-bo-device": "short.x" }), "nope")).toBeNull();
  });
  it("makes ids it can read back", () => {
    const c = newCred();
    expect(deviceCred(new Headers(), c)?.key).toBe(c.split(".")[0]);
    expect(newCred()).not.toBe(c);
  });
  it("gives the same short code on both sides", () => {
    expect(approvalCode(KEY)).toMatch(/^[A-Z2-9]{2}-[A-Z2-9]{2}$/);
    expect(approvalCode(KEY)).toBe(approvalCode(KEY));
    expect(approvalCode(KEY)).not.toBe(approvalCode("ZZZZZZZZZZZZZZZZZZZZ"));
  });
  it("takes the address only from the server's own stamp, never x-forwarded-for", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": "127.0.0.1" }))).toBe("");
    expect(clientIp(new Headers({ "x-bo-peer": "::ffff:192.168.1.31" }))).toBe("192.168.1.31");
  });
});

const GB = 1024 ** 3;
const now: HubNow = { at: 0, pc: "SHOP-PC", os: "Windows 11", cores: 4, cpuModel: "", cpuPct: 20, memUsed: 4 * GB, memTotal: 8 * GB, appRss: 0.5 * GB,
  diskFree: 100 * GB, diskTotal: 256 * GB, uptimeS: 3600, appUptimeS: 3600, devicesOnline: 3, dbBytes: GB, dbConnections: 5, dbMaxConnections: 40, lastBillAt: null };
const probe: HubProbe = { at: 0, appVersion: "0.2.5", platform: "win32", sleepMinutes: 0, firewall: "ok", firewallFixable: false, networkName: "Shop", networkCategory: "Private",
  dhcp: false, gateway: "192.168.1.1", mac: "A4:5E:60:1B:22:9C", iface: "Wi-Fi", discovery: true, otherHubs: [], lastBackupAt: Date.now(), backupDir: "D:\\Backups", sharing: true, port: 3017 };
const sync: SyncInfo = { on: true, ok: true, at: null, waiting: 0, error: null, conflicts: 0 };

describe("health alerts", () => {
  it("says nothing when all is well", () => expect(hubAlerts(now, probe, sync, 0)).toEqual([]));
  it("warns about sleep, a full disk, failing sync, old backups and waiting devices", () => {
    const a = hubAlerts({ ...now, diskFree: 2 * GB }, { ...probe, sleepMinutes: 30, lastBackupAt: Date.now() - 3 * 86400_000 }, { ...sync, ok: false, error: "no internet" }, 2);
    expect(a.map((x) => x.title)).toEqual(["2 new devices waiting.", "Sleep is on.", "Disk almost full.", "Cloud sync isn't working.", "No backup for 2 days."]);
  });
  it("doesn't nag about backups where the provider keeps them (setup D)", () => {
    expect(hubAlerts(now, { ...probe, backupDir: null, lastBackupAt: null }, sync, 0)).toEqual([]);
  });
});

describe("network checks", () => {
  const base = { sharing: true, port: 3017, probe, reach: [{ address: "192.168.1.20", ok: true, ms: 2 }], addresses: ["192.168.1.20"] };
  it("is all green on a good setup", () => {
    expect(networkChecks(base).filter((c) => c.ok === false)).toEqual([]);
  });
  it("offers Fix it for a missing Windows rule, and the MAC for a changing address", () => {
    const c = networkChecks({ ...base, probe: { ...probe, firewall: "missing", firewallFixable: true, dhcp: true, networkCategory: "Public" } });
    expect(c.find((x) => x.key === "firewall")).toMatchObject({ ok: false, action: "firewall" });
    expect(c.find((x) => x.key === "address")).toMatchObject({ ok: false, action: "copy-mac" });
    expect(c.find((x) => x.key === "address")!.fix).toContain("A4:5E:60:1B:22:9C");
    expect(c.find((x) => x.key === "category")!.ok).toBe(false);
  });
  it("flags a closed port and sharing switched off", () => {
    const c = networkChecks({ ...base, sharing: false, reach: [{ address: "192.168.1.20", ok: false, ms: 1500 }] });
    expect(c.find((x) => x.key === "sharing")!.ok).toBe(false);
    expect(c.find((x) => x.key === "port")!.ok).toBe(false);
  });
});
