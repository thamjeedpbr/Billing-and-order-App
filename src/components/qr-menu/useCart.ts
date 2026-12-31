"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Decimal from "decimal.js";
import { CART_KEPT_MS, ORDER_LIMITS } from "@/lib/qr-menu/order";
import type { GuestMenuData, MenuChoice, MenuItem } from "@/lib/qr-menu/rules";

export const readPhone = <T,>(k: string): T | null => { try { return JSON.parse(localStorage.getItem(k) ?? "null") as T | null; } catch { return null; } };
export const writePhone = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked: nothing is remembered */ } };
/** A random id. Not crypto.randomUUID: that is missing when a menu is opened over plain http. */
export const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

type Line = { id: number; qty: number; note: string };
export type CartLine = Line & { item: MenuItem; choice: MenuChoice; name: string; total: string };
export type Cart = { lines: CartLine[]; count: number; total: Decimal; qtyOf: (id: number) => number; set: (id: number, qty: number) => void; note: (id: number, note: string) => void; clear: () => void; /** one per cart as it stands: a retry of the same cart is the same order */ key: () => string };

/**
 * What the guest has picked. Kept on the phone for a few hours when `store` is given (the staff preview keeps nothing).
 * Names and prices always come from the menu on screen; an item that left the menu or sold out leaves the cart.
 */
export function useCart(menu: Pick<GuestMenuData, "items">, store?: string): Cart {
  const [lines, setLines] = useState<Line[]>([]);
  const key = useRef<{ of: string; key: string } | null>(null);
  useEffect(() => {
    if (!store) return;
    const s = readPhone<{ lines: Line[]; at: number }>(store);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- this phone's own memory, read once after loading
    if (s && Array.isArray(s.lines) && Date.now() - s.at < CART_KEPT_MS) setLines(s.lines.filter((l) => Number.isInteger(l?.id) && Number.isInteger(l?.qty) && l.qty > 0).map((l) => ({ id: l.id, qty: l.qty, note: String(l.note ?? "") })));
  }, [store]);
  const change = useCallback((fn: (l: Line[]) => Line[]) => setLines((was) => { const next = fn(was); if (store) writePhone(store, { lines: next, at: Date.now() }); return next; }), [store]);
  const set = useCallback((id: number, qty: number) => change((l) => {
    const n = Math.max(0, Math.min(ORDER_LIMITS.quantity, qty));
    if (!n) return l.filter((x) => x.id !== id);
    if (l.some((x) => x.id === id)) return l.map((x) => (x.id === id ? { ...x, qty: n } : x));
    return l.length >= ORDER_LIMITS.lines ? l : [...l, { id, qty: n, note: "" }];
  }), [change]);
  const note = useCallback((id: number, text: string) => change((l) => l.map((x) => (x.id === id ? { ...x, note: text.slice(0, ORDER_LIMITS.note) } : x))), [change]);
  const clear = useCallback(() => change(() => []), [change]);
  return useMemo(() => {
    const byId = new Map(menu.items.flatMap((item) => item.choices.map((choice) => [choice.id, { item, choice }] as const)));
    const full = lines.flatMap((l): CartLine[] => {
      const x = byId.get(l.id);
      return x && !x.choice.soldOut ? [{ ...l, ...x, name: x.item.choices.length > 1 ? `${x.item.name} - ${x.choice.name}` : x.item.name, total: new Decimal(x.choice.price).mul(l.qty).toFixed(2) }] : [];
    });
    const now = JSON.stringify(full.map((l) => [l.id, l.qty, l.note, l.choice.price]));
    return {
      lines: full, count: full.reduce((a, l) => a + l.qty, 0), total: full.reduce((a, l) => a.plus(l.total), new Decimal(0)), qtyOf: (id) => full.find((l) => l.id === id)?.qty ?? 0, set, note, clear,
      key: () => { if (key.current?.of !== now) key.current = { of: now, key: randomId() }; return key.current.key; },
    };
  }, [menu.items, lines, set, note, clear]);
}
