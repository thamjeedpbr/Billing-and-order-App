"use client";
import Link from "next/link";
import { useState } from "react";
import { Badge, Button, Input, LinkButton } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { tierName } from "@/lib/services/rental-pricing";
import { prefillHref, type PrefillItem } from "@/lib/rental-prefill";

export type DeskItem = {
  productId: number; name: string; sku: string | null; tracking: "unit" | "bulk"; total: number; booked: number; onHold: number; free: number;
  units: Array<{ id: number; serial: string; state: "free" | "booked" | "hold"; rentals: Array<{ id: number; rentNo: string }>; holdReason: string | null }>;
  rates: Array<{ tier: string; hours: number; price: string }>; price: string | null; label: string | null; deposit: string;
};
const STATE_TONE = { free: "green", booked: "blue", hold: "amber" } as const;

/**
 * The booking desk's grid (modules/rental.md §Booking desk): every item with free / booked / on hold, its tier rates and
 * the price of the chosen window. "Book" opens New rental with the window and that item; "Add" puts it in a small cart
 * so several items go on one rental.
 */
export function AvailabilityDesk({ rows, start, end, locationId, sym, back, canBook }: { rows: DeskItem[]; start: string; end: string; locationId: number; sym: string; back: string; canBook: boolean }) {
  const [cart, setCart] = useState<PrefillItem[]>([]);
  const [qty, setQty] = useState<Record<number, string>>({});
  const href = (items: PrefillItem[]) => prefillHref({ start, end, locationId, items });
  const inCart = (productId: number) => cart.filter((c) => c.productId === productId).reduce((a, c) => a + c.qty, 0);
  const add = (r: DeskItem, serialId: number | null = null) => {
    const left = r.free - inCart(r.productId);
    if (left <= 0) return;
    if (r.tracking === "unit") {
      const unit = serialId ?? r.units.find((u) => u.state === "free" && !cart.some((c) => c.serialId === u.id))?.id ?? null;
      setCart((c) => [...c, { productId: r.productId, qty: 1, serialId: unit }]);
    } else {
      const n = Math.min(Math.max(1, Number(qty[r.productId] || 1)), left);
      setCart((c) => { const same = c.find((x) => x.productId === r.productId); return same ? c.map((x) => (x === same ? { ...x, qty: x.qty + n } : x)) : [...c, { productId: r.productId, qty: n, serialId: null }]; });
    }
  };
  const total = cart.reduce((a, c) => a + Number(rows.find((r) => r.productId === c.productId)?.price ?? 0) * c.qty, 0);
  const name = (c: PrefillItem) => { const r = rows.find((x) => x.productId === c.productId); return `${r?.name ?? c.productId}${c.serialId ? ` · ${r?.units.find((u) => u.id === c.serialId)?.serial ?? ""}` : c.qty !== 1 ? ` × ${c.qty}` : ""}`; };
  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
        <table className="dt">
          <thead><tr><th>Item</th><th className="num">Free</th><th className="num">Booked</th><th className="num">On hold</th><th>Rates</th><th className="num">For this time</th><th>Units</th>{canBook && <th className="w-40" />}</tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.productId}>
              <td><div className="font-medium">{r.name}</div><div className="font-mono text-[11px] text-ink-soft">{r.sku}{r.tracking === "bulk" ? " · bulk" : ""}</div></td>
              <td className="num font-semibold">{r.free > 0 ? <span className="text-green-700">{r.free}</span> : <span className="text-red-700">0</span>}<span className="font-normal text-ink-soft"> / {r.total}</span></td>
              <td className="num">{r.booked || "—"}</td><td className="num">{r.onHold || "—"}</td>
              <td className="text-[11.5px] text-ink-soft">{r.rates.length ? r.rates.map((x) => `${tierName(x.tier, x.hours)} ${fmt(x.price, sym)}`).join(" · ") : "no rates"}</td>
              <td className="num">{r.price ? <><div className="font-semibold">{fmt(r.price, sym)}</div><div className="text-[11px] text-ink-soft">{r.label}{Number(r.deposit) > 0 ? ` · deposit ${fmt(r.deposit, sym)}` : ""}</div></> : "—"}</td>
              <td><div className="flex flex-wrap gap-1">{r.units.map((u) => (
                <Link key={u.id} href={`/rentals/availability/${u.id}?${back}`} title={u.state === "booked" ? u.rentals.map((x) => x.rentNo).join(", ") : u.holdReason ?? "free"} className="hover:opacity-80">
                  <Badge tone={STATE_TONE[u.state]}><span className="font-mono">{u.serial}</span>{u.state === "hold" ? " · hold" : ""}</Badge>
                </Link>))}</div></td>
              {canBook && <td>{r.free > 0 && r.price && <div className="flex items-center justify-end gap-1">
                {r.tracking === "bulk" && <Input type="number" min={1} max={r.free} value={qty[r.productId] ?? "1"} onChange={(e) => setQty((q) => ({ ...q, [r.productId]: e.target.value }))} className="!h-7 w-14" aria-label="Qty" />}
                <Button variant="ghost" className="!h-7 !px-2" disabled={inCart(r.productId) >= r.free} onClick={() => add(r)}>Add</Button>
                <LinkButton href={href([{ productId: r.productId, qty: r.tracking === "bulk" ? Math.min(Math.max(1, Number(qty[r.productId] || 1)), r.free) : 1, serialId: null }])} variant="secondary" className="!h-7 !px-2">Book</LinkButton>
              </div>}</td>}
            </tr>))}</tbody>
        </table>
      </div>
      {cart.length > 0 && <div className="sticky bottom-2 flex flex-wrap items-center gap-2 rounded-md border border-brand/40 bg-white px-3 py-2 shadow-[var(--shadow)]">
        <span className="text-[12px] font-semibold text-ink-soft">To book:</span>
        {cart.map((c, i) => <span key={i} className="inline-flex items-center gap-1 rounded-full bg-brand-soft px-2 py-0.5 text-[12px]">{name(c)}<button type="button" aria-label="Remove" onClick={() => setCart((x) => x.filter((_, j) => j !== i))}>×</button></span>)}
        <span className="flex-1" />
        <span className="text-[13px] font-semibold tabular-nums">about {fmt(total.toFixed(2), sym)}</span>
        <Button variant="ghost" onClick={() => setCart([])}>Clear</Button>
        <LinkButton href={href(cart)} variant="primary">Book {cart.length} item{cart.length === 1 ? "" : "s"}</LinkButton>
      </div>}
    </div>
  );
}
