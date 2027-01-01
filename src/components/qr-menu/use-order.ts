"use client";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

/**
 * Drag to reorder with a mouse or a finger. `lib/use-drag-order` rides on the browser's own drag events, which phones
 * don't send for a touch; the menu is often arranged on one. Only the grip drags, so the rest of a row scrolls and
 * taps as usual. The rows are the `li`s beside each other in one `ul`; arrow keys on the grip do the same.
 */
export function useOrder<T>(items: T[], apply: (next: T[]) => void, keyOf: (item: T) => string | number) {
  const [dragging, setDragging] = useState<string | number | null>(null);
  const now = useRef({ items, apply });
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => { now.current = { items, apply }; });
  useEffect(() => () => stop.current?.(), []);

  const move = (a: number, b: number) => {
    const list = [...now.current.items];
    if (a === b || a < 0 || b < 0 || a >= list.length || b >= list.length) return;
    list.splice(b, 0, ...list.splice(a, 1));
    now.current.items = list; // the next pointer event may come before React has drawn this one
    now.current.apply(list);
  };

  const start = (e: PointerEvent<HTMLElement>, i: number) => {
    if (e.button !== 0) return;
    const row = e.currentTarget.closest("li"), list = row?.parentElement;
    if (!row || !list) return;
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    const id = e.pointerId, key = keyOf(items[i]!);
    setDragging(key);
    // listened to on the window: React puts the row elsewhere in the page while it is held
    const onMove = (m: globalThis.PointerEvent) => {
      if (m.pointerId !== id) return;
      const at = now.current.items.findIndex((x) => keyOf(x) === key), rows = [...list.children].map((r) => r.getBoundingClientRect());
      if (at < 0 || rows.length !== now.current.items.length) return;
      let to = at;
      // past the middle of the next row, measured by its own height, so rows of different heights don't flicker
      while (to < rows.length - 1 && m.clientY > rows[to + 1]!.bottom - Math.min(rows[to + 1]!.height, rows[at]!.height) / 2) to++;
      if (to === at) while (to > 0 && m.clientY < rows[to - 1]!.top + Math.min(rows[to - 1]!.height, rows[at]!.height) / 2) to--;
      move(at, to);
      if (m.clientY < 90) window.scrollBy(0, -14); else if (m.clientY > window.innerHeight - 70) window.scrollBy(0, 14);
    };
    const end = (m?: globalThis.PointerEvent) => {
      if (m && m.pointerId !== id) return;
      window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerup", end); window.removeEventListener("pointercancel", end);
      stop.current = null; setDragging(null);
    };
    stop.current?.(); stop.current = () => end();
    window.addEventListener("pointermove", onMove); window.addEventListener("pointerup", end); window.addEventListener("pointercancel", end);
  };

  return {
    dragging,
    /** Spread onto the grip button. */
    grip: (i: number) => ({
      onPointerDown: (e: PointerEvent<HTMLElement>) => start(e, i),
      onKeyDown: (e: KeyboardEvent) => { const by = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0; if (by) { e.preventDefault(); move(i, i + by); } },
      style: { touchAction: "none", cursor: dragging != null ? "grabbing" : "grab" } as const,
    }),
  };
}
