import { describe, expect, it } from "vitest";
import { resolveStart } from "../src/lib/auth/landing-screens";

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
