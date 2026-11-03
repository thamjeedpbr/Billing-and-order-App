"use client";
import { useEffect, useRef, type ReactNode } from "react";

/**
 * A block pinned at the top of the page whose height is published as a CSS variable on the scrolling <main>
 * (`--ph-h` for the page header, `--tb-h` for the toolbar, `--pin-h` = both), so the next pinned thing — the
 * toolbar, then the grid's column headings — can sit exactly under it while the rows scroll.
 */
export function Pinned({ slot, className, children }: { slot: "ph" | "tb"; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const main = el.closest<HTMLElement>("main") ?? document.body;
    const set = () => {
      // the page header sticks above the page's top padding (negative top) so that padding never shows rows through it
      const pad = slot === "ph" ? parseFloat(getComputedStyle(main).paddingTop) || 0 : 0;
      main.style.setProperty(`--${slot}-h`, `${Math.max(0, el.offsetHeight - pad)}px`);
      const ph = parseFloat(main.style.getPropertyValue("--ph-h")) || 0, tb = parseFloat(main.style.getPropertyValue("--tb-h")) || 0;
      main.style.setProperty("--pin-h", `${ph + tb}px`);
    };
    set();
    const ro = new ResizeObserver(set); ro.observe(el);
    return () => { ro.disconnect(); main.style.removeProperty(`--${slot}-h`); const other = slot === "ph" ? "--tb-h" : "--ph-h"; main.style.setProperty("--pin-h", main.style.getPropertyValue(other) || "0px"); };
  }, [slot]);
  return <div ref={ref} className={className}>{children}</div>;
}
