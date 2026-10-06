"use client";
import { useCallback, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";

type Opts = { cols: number; rows: number; onDeleteRow?: (row: number) => void; onDuplicateRow?: (row: number) => void; onRowEnd?: (row: number) => void };

/** Props that make an input / select a grid cell. */
export const gridCell = (row: number, col: number) => ({ "data-cell": `${row}:${col}` });

/**
 * Excel-style keyboard grid (Money window, Journal, sale / purchase lines). Cells are ordinary inputs / selects tagged
 * with `gridCell(row, col)`; put `onKeyDown` on the table (`table` is its ref). Enter → next cell (Enter on the last
 * cell → `onRowEnd`, then the first cell of the next row), ↑ / ↓ → same column one row up / down (not on selects, which
 * use the arrows themselves), Ctrl+Delete → `onDeleteRow`, Ctrl+D → `onDuplicateRow`. A cell that handled the key
 * itself (an open type-ahead list) calls `preventDefault()` and the grid leaves it alone.
 */
export function useGridNav(table: RefObject<HTMLTableElement | null>, opts: Opts) {
  const o = useRef(opts);
  useLayoutEffect(() => { o.current = opts; });

  const focusCell = useCallback((row: number, col: number) => {
    const go = () => {
      const el = table.current?.querySelector<HTMLElement>(`[data-cell="${row}:${col}"]:not([disabled])`);
      if (el) { el.focus(); if (el instanceof HTMLInputElement) el.select(); }
      return !!el;
    };
    // at once, so keys typed right after Enter land in the new cell; a row that is only just being added gets a frame
    if (!go()) requestAnimationFrame(() => { if (!go()) setTimeout(go, 30); });
  }, [table]);

  const onKeyDown = useCallback((e: KeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented) return;
    const v = (e.target as HTMLElement).closest?.("[data-cell]")?.getAttribute("data-cell");
    if (!v) return;
    const [r, c] = v.split(":").map(Number) as [number, number];
    const { cols, rows, onDeleteRow, onDuplicateRow, onRowEnd } = o.current;
    const tag = (e.target as HTMLElement).tagName;
    if ((e.ctrlKey || e.metaKey) && e.key === "Delete" && onDeleteRow) { e.preventDefault(); onDeleteRow(r); focusCell(Math.max(0, Math.min(r, rows - 2)), c); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d" && onDuplicateRow) { e.preventDefault(); onDuplicateRow(r); focusCell(r + 1, c); return; }
    if (e.key === "Enter" && !e.shiftKey && tag !== "TEXTAREA" && tag !== "BUTTON") {
      e.preventDefault();
      // next enabled cell to the right; past the last one, the next row starts
      for (let k = c + 1; k < cols; k++) if (table.current?.querySelector(`[data-cell="${r}:${k}"]:not([disabled])`)) { focusCell(r, k); return; }
      onRowEnd?.(r); focusCell(r + 1, 0);
      return;
    }
    if (tag === "SELECT") return;
    if (e.key === "ArrowDown" && r < rows - 1) { e.preventDefault(); focusCell(r + 1, c); }
    else if (e.key === "ArrowUp" && r > 0) { e.preventDefault(); focusCell(r - 1, c); }
  }, [focusCell, table]);

  return { onKeyDown, focusCell };
}
