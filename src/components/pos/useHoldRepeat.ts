"use client";
import { useEffect, useRef } from "react";
import type { MouseEvent, PointerEvent } from "react";

/**
 * Press and hold a tile: after `delay` ms `fn` runs, then again every `every` ms while the finger stays down, until
 * `fn` returns false (nothing left to take off). The tap that ends a hold does not also count as a tap. A scroll
 * cancels the pointer, so dragging the grid never takes anything off.
 */
export function useHoldRepeat(delay = 550, every = 380) {
  const timer = useRef<number | null>(null);
  const fired = useRef(false);
  const stop = () => { if (timer.current != null) { window.clearTimeout(timer.current); timer.current = null; } };
  useEffect(() => stop, []);
  // the handlers stay on a tile that is not in the cart (fn null): a hold that just took its last one off must still
  // swallow the tap that ends it, or the release would add it back
  return (fn: (() => boolean) | null) => ({
    onPointerDown: (e: PointerEvent) => {
      if (e.button !== 0) return;
      fired.current = false;
      stop();
      if (!fn) return;
      const tick = () => {
        fired.current = true;
        try { navigator.vibrate?.(15); } catch {}
        timer.current = fn() ? window.setTimeout(tick, every) : null;
      };
      timer.current = window.setTimeout(tick, delay);
    },
    onPointerUp: stop,
    // (not reset on leave: a touch fires pointerleave after pointerup, before its click)
    onPointerLeave: stop,
    // no tap follows a touch the browser took for a scroll, so a later keyboard press must not be swallowed
    onPointerCancel: () => { stop(); fired.current = false; },
    // a long press must not open the browser's menu / text selection on a tablet
    onContextMenu: (e: MouseEvent) => e.preventDefault(),
    onClickCapture: (e: MouseEvent) => { if (fired.current) { e.preventDefault(); e.stopPropagation(); fired.current = false; } },
  });
}
