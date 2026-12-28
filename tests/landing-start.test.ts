import { describe, expect, it } from "vitest";
import { homeScreensFor, opensHome, resolveStart } from "../src/lib/auth/landing-screens";

describe("resolveStart — the user's own choice, else their roles', else Automatic", () => {
  const none = { homeScreen: null, posUiMode: null };
  it("no roles, nothing set", () => expect(resolveStart(none, [])).toEqual({ homeScreen: "auto", posUiMode: null }));
  it("takes the role's screen and POS look", () => {
    expect(resolveStart(none, [{ homeScreen: "pos", posUiMode: "simple" }])).toEqual({ homeScreen: "pos", posUiMode: "simple" });
  });
  it("the most particular role wins: counter / kitchen over dashboard over automatic", () => {
    expect(resolveStart(none, [{ homeScreen: "auto" }, { homeScreen: "dashboard" }, { homeScreen: "kds" }]).homeScreen).toBe("kds");
    expect(resolveStart(none, [{ homeScreen: "kds" }, { homeScreen: "pos", posUiMode: "classic" }])).toEqual({ homeScreen: "pos", posUiMode: "classic" });
  });
  it("POS look from another role when the winning one says nothing", () => {
    expect(resolveStart(none, [{ homeScreen: "pos" }, { homeScreen: "auto", posUiMode: "simple" }]).posUiMode).toBe("simple");
  });
  it("the user's own choice beats the role", () => {
    expect(resolveStart({ homeScreen: "dashboard", posUiMode: "classic" }, [{ homeScreen: "pos", posUiMode: "simple" }])).toEqual({ homeScreen: "dashboard", posUiMode: "classic" });
    expect(resolveStart({ homeScreen: "auto", posUiMode: null }, [{ homeScreen: "pos" }]).homeScreen).toBe("auto");
  });
  it("ignores junk values", () => {
    expect(resolveStart({ homeScreen: "nope", posUiMode: "big" }, [{ homeScreen: "x", posUiMode: "y" }])).toEqual({ homeScreen: "auto", posUiMode: null });
  });
});

describe("repair start screens", () => {
  it("are offered only where the repair module is on, or already chosen", () => {
    expect(homeScreensFor((m) => m !== "repair", "")).not.toContain("repairs");
    expect(homeScreensFor(() => true, "")).toEqual(expect.arrayContaining(["repairs", "repair_new"]));
    expect(homeScreensFor((m) => m !== "repair", "repair_new")).toContain("repair_new");
  });
  it("need a way to see jobs (any of the three) or to take one in", () => {
    const has = (...k: string[]) => (x: string) => k.includes(x);
    expect(opensHome("repairs", has("repair.view_assigned_only"))).toBe(true);
    expect(opensHome("repairs", has("repair.create"))).toBe(false);
    expect(opensHome("repair_new", has("repair.create"))).toBe(true);
    expect(opensHome("repair_new", has("repair.view_all"))).toBe(false);
  });
  it("beat a dashboard role and lose to the counter", () => {
    const none = { homeScreen: null, posUiMode: null };
    expect(resolveStart(none, [{ homeScreen: "dashboard" }, { homeScreen: "repairs" }]).homeScreen).toBe("repairs");
    expect(resolveStart(none, [{ homeScreen: "repairs" }, { homeScreen: "pos" }]).homeScreen).toBe("pos");
  });
});
