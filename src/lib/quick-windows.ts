"use client";
import { useSyncExternalStore } from "react";

/**
 * Quick windows: Receive payment, Make payment and Add expense as pop-ups over whatever page the user is on, instead of
 * a page of their own (components/shell/QuickWindows.tsx draws them). A window stays mounted while minimised, so it
 * comes back from the dock exactly as it was left; unlike the page dock (lib/dock.ts) it lives only as long as the
 * page — a reload closes it.
 */
export type QuickKind = "receive" | "pay" | "expense";
export type QuickWin = {
  id: string; kind: QuickKind; contactId: number | null; minimised: boolean;
  /** set by the screen inside: something typed or picked that is not saved */
  dirty: boolean;
  /** dock line: "QA Supplier One, ₹9,000.00" */
  subtitle?: string;
};

export const QUICK_TITLE: Record<QuickKind, string> = { receive: "Receive payment", pay: "Make payment", expense: "Add expense" };
export const QUICK_ICON: Record<QuickKind, string> = { receive: "coins", pay: "wallet", expense: "expense" };
/** The full page each window stands in for; a link to it opens the window instead. */
export const QUICK_PATH: Record<string, QuickKind> = { "/money/receive": "receive", "/money/pay": "pay", "/expenses/new": "expense" };

let wins: QuickWin[] = [];
const listeners = new Set<() => void>();
const set = (next: QuickWin[]) => { wins = next; listeners.forEach((l) => l()); };
let seq = 0;

export const quickWindows = {
  list: () => wins,
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
  /**
   * Open one: a window of the same kind already open (minimised or not) comes back as it was, unless it is for
   * someone else and nothing is typed in it yet. Whatever else is showing goes to the dock.
   */
  open(kind: QuickKind, contactId: number | null = null) {
    const same = wins.find((w) => w.kind === kind);
    let rest = wins.map((w) => (w.minimised ? w : { ...w, minimised: true }));
    if (same && (contactId == null || same.contactId === contactId || same.dirty)) { set(rest.map((w) => (w.id === same.id ? { ...w, minimised: false } : w))); return; }
    if (same) rest = rest.filter((w) => w.id !== same.id);
    set([...rest, { id: `qw${++seq}`, kind, contactId, minimised: false, dirty: false }]);
  },
  minimise(id: string) { set(wins.map((w) => (w.id === id ? { ...w, minimised: true } : w))); },
  restore(id: string) { set(wins.map((w) => (w.id === id ? { ...w, minimised: false } : w.minimised ? w : { ...w, minimised: true }))); },
  close(id: string) { set(wins.filter((w) => w.id !== id)); },
  patch(id: string, p: Partial<Pick<QuickWin, "dirty" | "subtitle">>) {
    const w = wins.find((x) => x.id === id);
    if (!w || (p.dirty === undefined || p.dirty === w.dirty) && (p.subtitle === undefined || p.subtitle === w.subtitle)) return;
    set(wins.map((x) => (x.id === id ? { ...x, ...p } : x)));
  },
};

/** For code that navigates (keyboard pickers): a quick-window page opens as its window. True when it did. */
export function openQuickHref(href: string): boolean {
  const url = new URL(href, window.location.href);
  const kind = url.origin === window.location.origin ? QUICK_PATH[url.pathname] : undefined;
  if (!kind) return false;
  const c = Number(url.searchParams.get("contact"));
  quickWindows.open(kind, Number.isSafeInteger(c) && c > 0 ? c : null);
  return true;
}

const EMPTY: QuickWin[] = [];
export function useQuickWindows(): QuickWin[] {
  return useSyncExternalStore(quickWindows.subscribe, quickWindows.list, () => EMPTY);
}
