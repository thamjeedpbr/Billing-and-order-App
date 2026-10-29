import { describe, it, expect } from "vitest";
import { parseFeed } from "@/lib/desktop/releases";

/** Settings › Desktop app reads the newest release's electron-builder update feeds (docs/18 §Releasing). */
describe("desktop update feed", () => {
  it("reads the version, date and every file with its size", () => {
    const yml = `version: 0.2.2
files:
  - url: Billing-and-Orders-0.2.2-mac-arm64.zip
    sha512: p3tW==
    size: 244871372
  - url: Billing-and-Orders-0.2.2-mac-arm64.dmg
    sha512: 7vP2==
    size: 251209912
path: Billing-and-Orders-0.2.2-mac-arm64.zip
sha512: p3tW==
releaseDate: '2026-10-29T07:55:20.771Z'
`;
    expect(parseFeed(yml)).toEqual({
      version: "0.2.2", date: "2026-10-29T07:55:20.771Z",
      files: [{ name: "Billing-and-Orders-0.2.2-mac-arm64.zip", size: 244871372 }, { name: "Billing-and-Orders-0.2.2-mac-arm64.dmg", size: 251209912 }],
    });
  });
  it("is null for anything that is not a feed", () => {
    expect(parseFeed("")).toBeNull();
    expect(parseFeed("<html>Not Found</html>")).toBeNull();
  });
});
