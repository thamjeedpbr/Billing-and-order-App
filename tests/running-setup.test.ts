import { describe, expect, it } from "vitest";
import { allowedSetups } from "@/lib/platform/constants";
import { runningSetup, sendState, syncingPcs, type SyncPc } from "@/lib/platform/running-setup";

const now = new Date();
const pc = (o: Partial<SyncPc> = {}): SyncPc => ({ id: 1, name: "PC", nodeCode: "S1", revokedAt: null, syncAt: now, syncPending: null, syncReportAt: null, isHub: null, ...o });

describe("allowedSetups", () => {
  it("adds and removes on top of the plan", () => {
    expect(allowedSetups(["cloud"], { setupsAdd: ["hub_sync"] })).toEqual(["cloud", "hub_sync"]);
    expect(allowedSetups(["cloud", "hub_sync", "per_pc"], { setupsRemove: ["per_pc"] })).toEqual(["cloud", "hub_sync"]);
    expect(allowedSetups(["cloud"], null)).toEqual(["cloud"]);
  });
});

describe("runningSetup", () => {
  it("is Cloud with no syncing PC, A for an offline-only business", () => {
    expect(runningSetup([], false)).toBe("cloud");
    expect(runningSetup([pc({ syncAt: null })], false)).toBe("cloud");
    expect(runningSetup([pc({ revokedAt: now })], false)).toBe("cloud");
    expect(runningSetup([pc({ syncAt: new Date(Date.now() - 40 * 86400_000) })], false)).toBe("cloud");
    expect(runningSetup([], true)).toBe("offline_hub");
  });
  it("is B for shop PCs, C when a PC keeps its own copy", () => {
    expect(runningSetup([pc()], false)).toBe("hub_sync");
    expect(runningSetup([pc({ isHub: true }), pc({ id: 2, isHub: true })], false)).toBe("hub_sync");
    expect(runningSetup([pc({ isHub: true }), pc({ id: 2, isHub: false })], false)).toBe("per_pc");
    expect(runningSetup([pc(), pc({ id: 2 })], false)).toBe("per_pc");
    expect(runningSetup([pc({ isHub: true }), pc({ id: 2 })], false)).toBe("hub_sync");
  });
  it("counts only PCs that synced", () => expect(syncingPcs([pc(), pc({ id: 2, syncAt: null })]).length).toBe(1));
});

describe("sendState", () => {
  it("is sent only when the PC said nothing waits, after its last sync", () => {
    expect(sendState(pc({ syncPending: false, syncReportAt: now }))).toBe("sent");
    expect(sendState(pc({ syncPending: true, syncReportAt: now }))).toBe("waiting");
    expect(sendState(pc())).toBe("unknown");
    expect(sendState(pc({ syncPending: false, syncReportAt: new Date(now.getTime() - 3600_000) }))).toBe("unknown");
  });
});
