import { describe, it, expect } from "vitest";
import { matches } from "../src/components/repairs/SuggestFields";

/** What comes up while typing a brand, a model or a problem on a repair job. */
describe("matches", () => {
  const models = ["iPhone 13 Pro", "Old iPhone", "iPhone 13", "Galaxy S23"];
  it("finds any part, in any case, and any word order", () => {
    expect(matches(models, "GALAXY")).toEqual(["Galaxy S23"]);
    expect(matches(models, "pro iph")).toEqual(["iPhone 13 Pro"]);
    expect(matches(models, "pixel")).toEqual([]);
  });
  it("puts the exact name first, then names that start with the text", () => {
    expect(matches(models, "iphone 13")).toEqual(["iPhone 13", "iPhone 13 Pro"]);
    expect(matches(models, "iphone")).toEqual(["iPhone 13 Pro", "iPhone 13", "Old iPhone"]);
  });
  it("gives everything for nothing typed, up to the limit", () => { expect(matches(models, "", 2)).toEqual(models.slice(0, 2)); });
});
