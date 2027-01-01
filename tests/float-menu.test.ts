import { describe, expect, it } from "vitest";
import { menuPlace } from "@/components/ui/FloatMenu";

const win = { width: 1200, height: 700 };
const button = (top: number, right = 1100) => ({ top, bottom: top + 36, right });

describe("where a row's menu opens", () => {
  it("under the button, right edges in line", () => {
    expect(menuPlace(button(300), { width: 200, height: 180 }, win)).toMatchObject({ top: 338, left: 900 });
  });
  it("above it on the last rows of the screen", () => {
    expect(menuPlace(button(640), { width: 200, height: 180 }, win)).toMatchObject({ top: 458, left: 900 });
  });
  it("stays inside the window near an edge, and scrolls when it is taller than the room", () => {
    expect(menuPlace(button(300, 120), { width: 240, height: 100 }, win).left).toBe(8);
    const p = menuPlace(button(300), { width: 200, height: 900 }, win);
    expect(p.top).toBe(338);
    expect(p.top + p.maxHeight).toBe(win.height - 8);
  });
});
