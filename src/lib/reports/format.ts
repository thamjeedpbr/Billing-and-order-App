import type { Column, Row, Cell } from "./types";
import { fmtDate, fmtDateTime } from "@/lib/format";
import Decimal from "decimal.js";

/** Sum numeric columns (client-safe copy: no server-only imports so the table component can use it). */
export function sumRows(columns: Column[], rows: Row[]): Row {
  const t: Row = {};
  for (const c of columns) {
    if (c.noTotal || !["money", "qty", "int"].includes(c.kind ?? "")) continue;
    // decimal sums (review L3): a column of money adds up to the cent, however many rows
    let s = new Decimal(0); for (const r of rows) s = s.plus(new Decimal(String(r[c.key] ?? 0) || 0));
    t[c.key] = c.kind === "int" ? s.toDecimalPlaces(0).toString() : s.toFixed(c.kind === "qty" ? 3 : 2);
  }
  return t;
}

/** CSV cell: raw numbers (no symbol) so spreadsheets can sum; dates in the app's display format. */
export function csvCell(c: Column, v: Cell, tz?: string | null): string {
  if (v == null) return "";
  if (c.kind === "date") return fmtDate(String(v), tz);
  if (c.kind === "datetime") return fmtDateTime(String(v), tz);
  if (["money", "qty", "int", "pct", "bar"].includes(c.kind ?? "")) return String(Number(v));
  return String(v);
}

/** `tz`: the business's time zone (a route handler has no per-request default — lib/format.ts). */
export function toCsv(columns: Column[], rows: Row[], totals?: Row | null, tz?: string | null) {
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const lines = [columns.map((c) => esc(c.label)).join(",")];
  for (const r of rows) lines.push(columns.map((c) => esc(csvCell(c, r[c.key], tz))).join(","));
  if (totals && Object.keys(totals).length) lines.push(columns.map((c, i) => esc(i === 0 && totals[c.key] == null ? "Total" : csvCell(c, totals[c.key], tz))).join(","));
  return "﻿" + lines.join("\n");
}

const NUMERIC = new Set(["money", "qty", "int", "pct", "bar"]);
/** Client-visible sort: `col` ascending, `-col` descending. Numeric kinds compare as numbers, dates as strings (ISO). */
export function sortRows(columns: Column[], rows: Row[], sort: string): Row[] {
  if (!sort) return rows;
  const desc = sort.startsWith("-"); const key = desc ? sort.slice(1) : sort;
  const col = columns.find((c) => c.key === key); if (!col) return rows;
  const isNum = NUMERIC.has(col.kind ?? "");
  // Blank cells sink to the bottom whichever way the column is sorted.
  return [...rows].sort((a, b) => {
    const x = a[key], y = b[key];
    if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
    const c = isNum ? Number(x) - Number(y) : String(x).localeCompare(String(y));
    return desc ? -c : c;
  });
}
