"use client";
import { useSyncExternalStore } from "react";

/**
 * The dock: screens a user minimised while in the middle of them (a half-made invoice, a purchase being received).
 * Each item keeps the editor's own state so it comes back exactly as it was. Lives in sessionStorage, so it is
 * per browser tab and gone when the tab closes — like windows on a desktop, not like saved drafts.
 */
export type DockItem = {
  id: string;
  /** what it is: "New invoice" */
  title: string;
  /** where it was: "Rafeeq Stores, 3 items, ₹3,300" */
  subtitle?: string;
  /** icon name from shell/icons */
  icon: string;
  /** page to reopen (without the restore param) */
  href: string;
  /** the editor's state, as the editor's own `getState()` returned it */
  state: unknown;
  savedAt: number;
};

const KEY = "dock.items";
const listeners = new Set<() => void>();
let cache: DockItem[] | null = null;
const EMPTY: DockItem[] = [];

function read(): DockItem[] {
  if (cache) return cache;
  try { cache = JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as DockItem[]; } catch { cache = []; }
  return cache;
}
function write(items: DockItem[]) {
  cache = items;
  try { sessionStorage.setItem(KEY, JSON.stringify(items)); } catch { /* storage full or blocked: the dock just forgets */ }
  listeners.forEach((l) => l());
}

export const dock = {
  list: (): DockItem[] => (typeof window === "undefined" ? EMPTY : read()),
  /** Add (or replace, by id) a minimised screen. */
  put(item: Omit<DockItem, "savedAt">) {
    write([...read().filter((i) => i.id !== item.id), { ...item, savedAt: Date.now() }]);
  },
  remove(id: string) { write(read().filter((i) => i.id !== id)); },
  /** Remove and hand back the item (restoring it). */
  take(id: string): DockItem | undefined {
    const item = read().find((i) => i.id === id);
    if (item) write(read().filter((i) => i.id !== id));
    return item;
  },
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
};

/** The dock's items, live. Empty on the server and until mounted. */
export function useDock(): DockItem[] {
  return useSyncExternalStore(dock.subscribe, dock.list, () => EMPTY);
}

/** Stable id for an editor instance so re-minimising the same screen replaces its dock item. */
export const newDockId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
