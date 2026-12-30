"use client";
import { usePathname } from "next/navigation";
import { useEffect } from "react";

/**
 * Phones (< 640 px): every plain `table.dt` (reports, detail pages, settings) reads as cards instead of scrolling
 * sideways, as Quikpair's reports do (docs/24 §4): the first column is the card's name, the last amount stands beside it,
 * the rest are "label … value" lines. This only marks the cells (`data-th`, `data-cell`); the look is in globals.css
 * (`.dt[data-cards]`). Left alone: tables of one or two columns (they fit), `.dt-plain`, and lists with their own cards.
 */
const EMPTY = /^[—–-]?$/;
/** nothing to read on a report card: "0", "₹0.00", "0%" */
const ZERO = /^\D{0,4}0([.,]0+)?\s?%?$/;
const OWN = '[class*="max-sm:hidden"], .dt-plain, [data-print]';
const text = (e: Element) => (e.textContent ?? "").trim();
const set = (e: Element, k: string, v: string | null) => { if (v === null) { if (e.hasAttribute(k)) e.removeAttribute(k); } else if (e.getAttribute(k) !== v) e.setAttribute(k, v); };

function mark(table: HTMLTableElement) {
  if (table.closest(OWN)) return;
  const head = table.tHead?.rows[table.tHead.rows.length - 1];
  if (!head) return;
  const n = [...head.cells].reduce((a, c) => a + c.colSpan, 0);
  if (n < 2 || (n === 2 && !/^actions?$/i.test(text(head.cells[head.cells.length - 1]!)))) return; // two plain columns fit as they are
  const labels: string[] = []; let figure = -1; const report = table.classList.contains("report-grid");
  for (const th of head.cells) { if (/\b(num|amt)\b/.test(th.className)) figure = labels.length; for (let i = 0; i < th.colSpan; i++) labels.push(text(th).replace(/[▲▼↑↓]/g, "").trim()); }
  // a report's main figure is its total, not whatever amount comes last ("Due", "Refunded")
  const total = report ? labels.findIndex((l, i) => i > 0 && /^(total|net total|amount|net sales|net amount|closing|balance|profit|gross profit|value|cost value|bill value)$/i.test(l)) : -1;
  if (total > 0) figure = total;
  { let i = 0; for (const th of head.cells) { if (th.classList.contains("fig")) figure = i; i += th.colSpan; } } // the page names its figure
  // the name column: not the row number, and not the date when a name or number follows it
  const nums = new Set<number>(); { let i = 0; for (const th of head.cells) { if (/\b(num|amt)\b/.test(th.className)) nums.add(i); i += th.colSpan; } }
  const named = labels.findIndex((l, i) => l && !nums.has(i) && !/^(#|no\.?|sl\.?|actions?|status|type|state)$/i.test(l) && !/^(date|when|time|day|month)\b/i.test(l));
  const wordy = named >= 0 && /^(date|when|time)\b/i.test(labels[0] ?? "") ? named : labels.findIndex((l) => l && !/^(#|no\.?|sl\.?)$/i.test(l));
  const title = wordy < 0 ? 0 : wordy; if (figure === title) figure = -1;
  set(table, "data-cards", "");
  for (const body of [...table.tBodies, ...(table.tFoot ? [table.tFoot] : [])]) for (const tr of body.rows) {
    let at = 0;
    for (const td of tr.cells) {
      const label = labels[at] ?? "", controls = td.querySelector("button, a[role=button], input, select, textarea") !== null;
      const kind = td.colSpan > 1 ? (text(td) || controls ? (at === 0 && [...tr.cells].slice(1).some((c) => !EMPTY.test(text(c))) ? "title" : "full") : "none") // a group or total row: its name beside its figure
        : td.classList.contains("wide-only") ? "none"
        : at === title ? (EMPTY.test(text(td)) && !controls && !td.querySelector("img, svg") ? "none" : "title")
        : /^(#|sl\.?)$/i.test(label) ? "none"
        : !text(td) && !controls && !td.querySelector("img, svg") ? "none"
        : !label || /^actions?$/i.test(label) ? "acts"
        : !controls && (EMPTY.test(text(td)) || (report && at !== figure && ZERO.test(text(td)))) ? "none"
        : at === figure ? "figure" : "line";
      if (kind === "acts") for (const b of td.querySelectorAll("button")) if (/^[✕×]$/.test(text(b))) set(b, "data-rm", ""); // a bare ✕ reads "Remove" on a card
      set(td, "data-cell", kind); set(td, "data-th", kind === "line" ? label : null);
      at += td.colSpan;
    }
  }
}

/**
 * Phones: a page that opens with the cursor in a box would pop the keyboard up over it before anything is read, so
 * that first focus is dropped. A box the user taps, or one in a sheet they opened, keeps its focus.
 */
function NoKeyboardOnOpen() {
  const path = usePathname();
  useEffect(() => {
    if (!window.matchMedia("(max-width: 639px)").matches) return;
    const typing = (e: Element | null): e is HTMLElement => !!e?.matches("main :is(input, textarea)") && !e.closest("[role=dialog], dialog");
    const drop = () => { const e = document.activeElement; if (typing(e)) e.blur(); };
    let on = true;
    const stop = () => { on = false; };
    const focus = () => { if (on) drop(); };
    drop();
    document.addEventListener("focusin", focus);
    for (const ev of ["pointerdown", "keydown"] as const) document.addEventListener(ev, stop, { once: true, capture: true });
    const t = setTimeout(stop, 2500);
    return () => { clearTimeout(t); stop(); document.removeEventListener("focusin", focus); for (const ev of ["pointerdown", "keydown"] as const) document.removeEventListener(ev, stop, { capture: true }); };
  }, [path]);
  return null;
}

export function PhoneTables() {
  useEffect(() => {
    const small = window.matchMedia("(max-width: 639px)");
    let later: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      if (!small.matches) return;
      for (const t of document.querySelectorAll<HTMLTableElement>("table.dt")) {
        // in development React warns about marks made before it has taken over streamed HTML: wait for it there
        if (process.env.NODE_ENV === "development" && !Object.keys(t).some((k) => k.startsWith("__react"))) { clearTimeout(later); later = setTimeout(run, 150); continue; }
        mark(t);
      }
    };
    run();
    // runs before the browser paints, so a table never shows first
    const seen = new MutationObserver(run);
    seen.observe(document.body, { childList: true, subtree: true, characterData: true });
    small.addEventListener("change", run);
    return () => { clearTimeout(later); seen.disconnect(); small.removeEventListener("change", run); };
  }, []);
  return <NoKeyboardOnOpen />;
}
