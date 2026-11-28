"use client";
import { useEffect, useRef } from "react";

/**
 * Tell a barcode scanner from a person typing, key by key. A scanner is a keyboard that types the whole code within a
 * few milliseconds per key and presses Enter:
 *   - keys closer than `gapMs` apart belong to one burst; a slower key starts a new one (a person never qualifies);
 *   - Enter right after at least `minLength` burst keys = a scan (`{ scan: code }`).
 * Shift / Caps Lock are ignored (scanners press Shift for capitals); other non-character keys end the burst.
 * Pure — no DOM — so it can be tested.
 */
export function createScanDetector({ minLength = 6, gapMs = 40 }: { minLength?: number; gapMs?: number } = {}) {
  let buf = "", last = -Infinity;
  return {
    /** Feed one keydown. `start`: this key began a new burst (where the text is going). `scan`: a complete scan. */
    key(k: string, t: number, mods = false): { start?: true; scan?: string } {
      if (k === "Shift" || k === "CapsLock") return {};
      if (mods) { buf = ""; return {}; }
      const fast = t - last <= gapMs;
      last = t;
      if (k === "Enter") {
        const code = buf.trim();
        buf = "";
        return fast && code.length >= minLength ? { scan: code } : {};
      }
      if (k.length !== 1) { buf = ""; return {}; }
      const start = !fast || !buf;
      if (!fast) buf = "";
      buf += k;
      return start ? { start: true } : {};
    },
  };
}

/**
 * Catch a scanner wherever the focus is (nothing has to be clicked first) and hand the code to `onScan`. The scan's
 * Enter is swallowed (it must not submit a form or pick a list row), and if the burst landed in a text box, it is taken
 * back out of it. Off while `enabled` is false (e.g. another window is open over this screen).
 */
export function useScannerInput(onScan: (code: string) => void, { enabled = true, minLength = 6, gapMs = 40 }: { enabled?: boolean; minLength?: number; gapMs?: number } = {}) {
  const cb = useRef(onScan);
  useEffect(() => { cb.current = onScan; });
  useEffect(() => {
    if (!enabled) return;
    const d = createScanDetector({ minLength, gapMs });
    let target: EventTarget | null = null;
    const onKey = (e: KeyboardEvent) => {
      const r = d.key(e.key, e.timeStamp || performance.now(), e.ctrlKey || e.metaKey || e.altKey);
      if (r.start) target = e.target;
      if (!r.scan) return;
      e.preventDefault();
      e.stopPropagation();
      takeBack(target, r.scan);
      cb.current(r.scan);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled, minLength, gapMs]);
}

/** Remove the scanned characters from the end of the box they were typed into (React-controlled boxes included). */
function takeBack(target: EventTarget | null, code: string) {
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
  if (!target.value.endsWith(code)) return;
  const proto = target instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(target, target.value.slice(0, -code.length));
  target.dispatchEvent(new Event("input", { bubbles: true }));
}
