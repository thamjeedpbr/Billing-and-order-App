import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Print pages have no app layout to send a signed-out person to the login page: each must use pageSession. */
const ROOT = "src/app/(print)";
const pages = readdirSync(ROOT, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith("page.tsx")).map((f) => [f, readFileSync(join(ROOT, f), "utf8")] as const);

describe("print pages, signed out", () => {
  it("finds the pages", () => expect(pages.length).toBeGreaterThan(25));
  it("never throw for a missing sign-in: pageSession, not requireSession / requirePermission", () => {
    expect(pages.filter(([, src]) => /\brequire(Session|Permission)\(/.test(src)).map(([f]) => f)).toEqual([]);
  });
});
