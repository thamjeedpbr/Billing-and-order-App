import { describe, expect, it } from "vitest";
import { ZatcaPacer, ZatcaRateLimited, isZatcaRateLimited } from "@/lib/zatca/pace";

describe("ZATCA send pacing", () => {
  it("pauses between sends, not before the first", async () => {
    const waits: number[] = [];
    const p = new ZatcaPacer(1000, async (ms) => { waits.push(ms); });
    expect(await p.next()).toBe(true);
    expect(waits).toEqual([]);
    expect(await p.next()).toBe(true);
    expect(await p.next()).toBe(true);
    expect(waits).toEqual([1000, 1000]);
  });

  it("stops the run after a 429 (code or the job's error)", async () => {
    const a = new ZatcaPacer(0);
    await a.next(); a.saw(429);
    expect(await a.next()).toBe(false);

    const b = new ZatcaPacer(0);
    await b.next(); b.saw(new ZatcaRateLimited("ZATCA 429: HTTP 429"));
    expect(b.rateLimited).toBe(true);
    expect(await b.next()).toBe(false);
  });

  it("keeps going after other failures", async () => {
    const p = new ZatcaPacer(0);
    await p.next(); p.saw(new Error("ZATCA 503")); p.saw(500);
    expect(await p.next()).toBe(true);
    expect(isZatcaRateLimited(new Error("x"))).toBe(false);
  });
});
