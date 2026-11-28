import { describe, it, expect } from "vitest";
import { createScanDetector } from "../src/components/shared/useScannerInput";

/** Type `text` then Enter, `gap` ms per key, starting at `t0`; returns the scan (if any). */
function type(d: ReturnType<typeof createScanDetector>, text: string, gap: number, t0 = 1000) {
  let t = t0;
  for (const k of text) { d.key(k, t); t += gap; }
  return d.key("Enter", t).scan ?? null;
}

describe("createScanDetector", () => {
  it("takes a fast burst + Enter as a scan", () => {
    expect(type(createScanDetector(), "5449000000996", 8)).toBe("5449000000996");
  });
  it("ignores a person typing", () => {
    expect(type(createScanDetector(), "5449000000996", 120)).toBeNull();
  });
  it("needs enough characters", () => {
    expect(type(createScanDetector(), "123", 5)).toBeNull();
  });
  it("starts again after a pause, so text typed earlier is not part of the scan", () => {
    const d = createScanDetector();
    d.key("P", 0); d.key("e", 150);
    expect(type(d, "96385074", 6, 2000)).toBe("96385074");
  });
  it("lets Shift through (capitals from a scanner)", () => {
    const d = createScanDetector();
    let t = 0;
    for (const k of ["Shift", "A", "B", "1", "2", "3", "4"]) { d.key(k, t); t += 5; }
    expect(d.key("Enter", t).scan).toBe("AB1234");
  });
  it("Enter after a slow pause is not a scan", () => {
    const d = createScanDetector();
    let t = 0;
    for (const k of "12345678") { d.key(k, t); t += 5; }
    expect(d.key("Enter", t + 500).scan).toBeUndefined();
  });
  it("marks where a burst starts", () => {
    const d = createScanDetector();
    expect(d.key("1", 0).start).toBe(true);
    expect(d.key("2", 5).start).toBeUndefined();
  });
});
