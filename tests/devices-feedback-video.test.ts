import { describe, expect, it } from "vitest";
import { cleanDeviceTypes, deviceTypeOf, DEFAULT_DEVICE_TYPES, specLine, usedDeviceSettings } from "@/lib/services/used-devices-config";
import { feedbackSettings, aspectAverage, needsFollowUp, showGoogle, cleanUrl, askedQuestions } from "@/lib/services/feedback-config";
import { videoSettings, publicVideoSettings, youtubeEmbed } from "@/lib/services/video-config";
import { repairSettings, chipsFor, promisedFor, qcDone } from "@/lib/services/repair-settings";

// docs/30 slices A–E: the pure settings normalisers and helpers behind device types, feedback, video and repair round 4.
describe("device types (any device)", () => {
  it("falls back to the built-in types and always keeps Phone", () => {
    expect(cleanDeviceTypes(undefined)).toBe(DEFAULT_DEVICE_TYPES);
    const t = cleanDeviceTypes([{ key: "Laptop!", label: "Laptop", idKind: "serial", specs: [{ key: "ram", label: "RAM", kind: "pick", choices: ["8GB", "16GB"] }, { key: "ram", label: "dup" }] }]);
    expect(t[0]!.key).toBe("phone");
    expect(t[0]!.hidden).toBe(true);
    const laptop = t.find((x) => x.key === "laptop")!;
    expect(laptop.idKind).toBe("serial");
    expect(laptop.specs).toEqual([{ key: "ram", label: "RAM", kind: "pick", choices: ["8GB", "16GB"] }]);
  });
  it("finds a device's type; unknown keys become Other, blank is Phone", () => {
    const s = usedDeviceSettings({});
    expect(deviceTypeOf(s, null).key).toBe("phone");
    expect(deviceTypeOf(s, "nope").key).toBe("other");
  });
  it("prints the specs in the type's order", () => {
    const t = { ...DEFAULT_DEVICE_TYPES[0]!, specs: [{ key: "storage", label: "Storage", kind: "text" as const }, { key: "screen", label: "Screen", kind: "number" as const, unit: "in" }, { key: "battery", label: "Battery", kind: "number" as const }] };
    expect(specLine(t, { storage: "128GB", batteryHealth: 88 }, { screen: 14 })).toBe("128GB · 14 in · battery 88%");
  });
});

describe("feedback settings", () => {
  it("fills defaults and clamps", () => {
    const f = feedbackSettings({ feedback: { lowRating: { atOrBelow: 9 }, editDays: -3, googleReviewUrl: "javascript:alert(1)" } });
    expect(f.lowRating.atOrBelow).toBe(4);
    expect(f.editDays).toBe(0);
    expect(f.googleReviewUrl).toBe("");
    expect(f.sources.sale.on).toBe(false);
    expect(askedQuestions(f, "repair").length).toBe(5);
  });
  it("keeps only http(s) review links", () => {
    expect(cleanUrl("https://g.page/r/abc/review")).toBe("https://g.page/r/abc/review");
    expect(cleanUrl("ftp://x")).toBe("");
  });
  it("averages star answers and decides follow-up / Google", () => {
    expect(aspectAverage({ a: 5, b: 4, c: 0 })).toBe(4.5);
    expect(aspectAverage({})).toBeNull();
    const f = feedbackSettings({ feedback: { googleReviewUrl: "https://g.page/x" } });
    expect(needsFollowUp(f, 3)).toBe(true);
    expect(needsFollowUp(f, 4)).toBe(false);
    expect(showGoogle(f, 5)).toBe(true);
    expect(showGoogle(f, 3)).toBe(false);
  });
});

describe("video evidence settings", () => {
  it("never sends saved secrets to the browser", () => {
    const v = videoSettings({ video: { own: { clientSecret: "v1.abc", refreshToken: "v1.def", channelTitle: "Shop" } } });
    expect(v.own.clientSecret).toBe("v1.abc");
    expect(videoSettings({ video: { own: { clientSecret: "plain" } } }).own.clientSecret).toBeNull();
    const p = publicVideoSettings(v);
    expect(p.own.clientSecret).toBe("saved");
    expect(p.own.refreshToken).toBe("saved");
    expect(youtubeEmbed("a b")).toContain("a%20b");
  });
});

describe("repair round 4", () => {
  it("picks chips per device type, else the shop's", () => {
    const rs = repairSettings({ repair: { typeChips: { laptop: { problems: ["Keyboard"] } } } });
    expect(chipsFor(rs, "laptop").problems).toEqual(["Keyboard"]);
    expect(chipsFor(rs, "phone").problems).toEqual(rs.problems);
  });
  it("priority sets the promised time; QC needs a sign-off only with a second user", () => {
    const rs = repairSettings({ repair: { priority: { expressHours: 2 } } });
    const from = new Date("2026-01-01T00:00:00Z");
    expect(promisedFor(rs, "express", from)?.toISOString()).toBe("2026-01-01T02:00:00.000Z");
    expect(qcDone(rs, { at: "x" })).toBe(!rs.qc.secondUser);
    expect(qcDone(rs, {})).toBe(false);
  });
});
