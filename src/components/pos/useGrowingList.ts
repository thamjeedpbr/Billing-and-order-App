"use client";
import { useEffect, useRef, useState } from "react";

/**
 * Draws a long tile list a screenful at a time: the first `step` items, then `step` more each time the sentinel
 * (placed after the last tile) comes within reach of the scroll. A shop with thousands of items would otherwise put
 * every tile on the page and redraw them all on each tap. A new list (another tab, another search) starts again.
 */
export function useGrowingList<T>(items: readonly T[], step = 120) {
  const [state, setState] = useState({ items, n: step });
  let n = state.n;
  if (state.items !== items) {
    n = step;
    setState({ items, n: step });
  }
  const sentinelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || n >= items.length) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setState((s) => ({ ...s, n: s.n + step })); }, { rootMargin: "800px" });
    io.observe(el);
    return () => io.disconnect();
  }, [n, items.length, step]);
  return { shown: n >= items.length ? items : items.slice(0, n), hasMore: n < items.length, sentinelRef };
}
