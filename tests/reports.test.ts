import { describe, it, expect } from "vitest";
import { resolveRange, localDate } from "@/lib/reports/range";
import { sortRows } from "@/lib/reports/format";
import { toCsv, sumRows } from "@/lib/reports/format";
import type { Column, Row } from "@/lib/reports/types";

const TZ = "Asia/Kolkata";

describe("report ranges", () => {
  it("presets resolve to inclusive local dates", () => {
    const today = localDate(TZ);
    expect(resolveRange({}, TZ, 4, "today")).toEqual({ from: today, to: today, range: "today" });
    expect(resolveRange({ range: "yesterday" }, TZ, 4, "month")).toEqual({ from: localDate(TZ, 1), to: localDate(TZ, 1), range: "yesterday" });
    expect(resolveRange({ range: "week" }, TZ, 4, "month")).toEqual({ from: localDate(TZ, 6), to: today, range: "week" });
    expect(resolveRange({ range: "all" }, TZ, 4, "month")).toEqual({ from: "", to: "", range: "all" });
  });
  it("custom from/to wins over a preset and an unknown preset falls back to the default", () => {
    expect(resolveRange({ range: "week", from: "2026-01-01", to: "2026-01-31" }, TZ, 4, "month")).toEqual({ from: "2026-01-01", to: "2026-01-31", range: "custom" });
    expect(resolveRange({ range: "bogus" }, TZ, 4, "today").range).toBe("today");
  });
  it("financial year starts on the configured month", () => {
    const r = resolveRange({ range: "fy" }, TZ, 4, "month");
    const [y, m] = localDate(TZ).split("-").map(Number) as [number, number];
    expect(r.from).toBe(`${m >= 4 ? y : y - 1}-04-01`);
  });
});

const cols: Column[] = [{ key: "name", label: "Name" }, { key: "qty", label: "Qty", kind: "qty" }, { key: "total", label: "Total", kind: "money" }, { key: "unit", label: "Unit price", kind: "money", noTotal: true }];
const rows: Row[] = [{ name: "b", qty: "2", total: "10.5", unit: "5.25" }, { name: "a", qty: "10", total: "9.999", unit: "1" }, { name: "c", qty: null, total: "0", unit: null }];

describe("sorting and totals", () => {
  it("sorts numeric kinds as numbers and text as text; nulls last", () => {
    expect(sortRows(cols, rows, "qty").map((r) => r.name)).toEqual(["b", "a", "c"]);
    expect(sortRows(cols, rows, "-qty").map((r) => r.name)).toEqual(["a", "b", "c"]);
    expect(sortRows(cols, rows, "name").map((r) => r.name)).toEqual(["a", "b", "c"]);
    expect(sortRows(cols, rows, "nope")).toBe(rows);
  });
  it("sums money/qty/int columns and skips noTotal", () => {
    expect(sumRows(cols, rows)).toEqual({ qty: "12.000", total: "20.50" });
  });
});

describe("csv", () => {
  it("writes raw numbers, quotes commas, and appends totals", () => {
    const csv = toCsv(cols, [{ name: "Chicken, live", qty: "2.5", total: "10.5", unit: "4.2" }], { total: "10.50", qty: "2.500" });
    const lines = csv.replace("﻿", "").split("\n");
    expect(lines[0]).toBe("Name,Qty,Total,Unit price");
    expect(lines[1]).toBe('"Chicken, live",2.5,10.5,4.2');
    expect(lines[2]).toBe("Total,2.5,10.5,");
  });
});
