"use client";
import { useEffect, useState, useTransition } from "react";
import Decimal from "decimal.js";
import { Alert, Button } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { fmt } from "@/components/documents/money";
import { billPoints, customerPoints } from "@/lib/services/sales";
import { fmtPts, redeemLimit, type RedeemRules } from "@/lib/loyalty-config";

/** What a payment window needs to offer the customer's points (modules/loyalty.md §6). */
export type PointsOffer = { balance: string; rules: RedeemRules; /** the whole bill */ billTotal: string | number; /** points money already on it */ used?: string; /** a lower limit, when the bill is really several bills (redeemLimitOver) */ most?: string };

/** Or what to look up: the picked customer's points for a new bill of this total, or those for a bill already made. */
export type PointsAsk = { billTotal: string | number } | { billId: number };

/** The offer a payment window shows: given ready-made, or looked up for its customer. Null until known, or not offered. */
export function usePointsOffer(points: PointsOffer | PointsAsk | null | undefined, customer: { id?: number | null; isDefault?: boolean | null } | null | undefined): PointsOffer | null {
  const ready = points && "rules" in points ? points : null;
  const named = customer?.id && !customer.isDefault ? Number(customer.id) : null;
  const billId = points && !ready && "billId" in points ? points.billId : null;
  const id = billId ?? (points && !ready ? named : null), ofBill = billId != null;
  const [found, setFound] = useState<{ id: number; ofBill: boolean; balance: string; rules: RedeemRules; billTotal?: string; used?: string } | null>(null);
  useEffect(() => {
    if (!id) return;
    let live = true;
    (ofBill ? billPoints(id) : customerPoints(id)).then((v) => { if (live) setFound(v && { id, ofBill, ...v }); }).catch(() => {});
    return () => { live = false; };
  }, [id, ofBill]);
  if (ready || !points) return ready;
  if (!found || found.id !== id || found.ofBill !== ofBill) return null;
  return { balance: found.balance, rules: found.rules, billTotal: "billTotal" in points ? points.billTotal : found.billTotal ?? 0, used: found.used };
}

const num = (v: string) => { try { const d = new Decimal(v || 0); return d.isNaN() ? new Decimal(0) : d; } catch { return new Decimal(0); } };
/** The most points that can go on the bill, and what a number of points is worth. The server checks the same rules again. */
export const pointsMost = (o: PointsOffer, due: Decimal.Value) => {
  const one = redeemLimit(o.rules, { balance: o.balance, due, total: o.billTotal, used: o.used ?? 0 });
  return o.most == null ? one : Decimal.min(one, o.most);
};
export const pointsWorth = (o: PointsOffer, points: string) => num(points).mul(o.rules.pointValue).toDecimalPlaces(2);
/** Why this number of points can't be used; null = fine. */
export function pointsProblem(o: PointsOffer, points: string, due: Decimal.Value): string | null {
  const p = num(points), most = pointsMost(o, due);
  if (p.lte(0)) return "Enter the points to use";
  if (most.lte(0)) return "No points can be used on this bill";
  if (p.gt(most)) return `At most ${fmtPts(most)} points can be used on this bill`;
  if (!p.mod(o.rules.redeemStep).isZero()) return `Use points in steps of ${fmtPts(o.rules.redeemStep)}`;
  return null;
}

/** The "Use points" row: a tick and the number of points, with what they are worth. Nothing when no points can be used. */
export function PointsRow({ offer, due, on, points, sym, onChange }: { offer: PointsOffer; /** what the points could pay */ due: string; on: boolean; points: string; sym: string; onChange: (on: boolean, points: string) => void }) {
  const most = pointsMost(offer, due);
  // still shown when ticked, so it can be taken off again (the wallet may have covered the bill since)
  if (most.lte(0) && !on) return Number(offer.balance) > 0 && Number(offer.balance) < offer.rules.minRedeem
    ? <p className="mb-3 text-[12.5px] text-ink-soft">{fmtPts(offer.balance)} points. They can be used from {fmtPts(offer.rules.minRedeem)} points.</p> : null;
  const problem = on ? pointsProblem(offer, points, due) : null;
  return (
    <div className={`mb-3 rounded-lg border px-3 py-2 ${on ? "border-accent bg-brand-soft/70" : "border-line"}`}>
      <div className="flex items-center gap-3">
        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
          <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked, points || most.toString())} className="h-4 w-4 accent-[var(--color-accent)]" />
          <span className="min-w-0">
            <span className="block text-[14px] font-semibold">Use points</span>
            <span className="block text-[12px] text-ink-soft">{fmtPts(offer.balance)} points · up to {fmtPts(most)} here = {fmt(pointsWorth(offer, most.toString()).toFixed(2), sym)}</span>
          </span>
        </label>
        {on && (
          <span className="shrink-0 text-right">
            <input type="number" inputMode="decimal" step={offer.rules.redeemStep} min={0} max={most.toNumber()} value={points} onChange={(e) => onChange(true, e.target.value)} onFocus={(e) => e.target.select()} aria-label="Points to use"
              className="h-8 w-28 rounded-md border border-line bg-white px-2 text-right font-semibold tabular-nums !outline-none focus:border-accent focus:ring-2 focus:ring-accent/20 max-sm:h-11" />
            <span className="block text-[12px] text-ink-soft">= {fmt(pointsWorth(offer, points).toFixed(2), sym)}</span>
          </span>
        )}
      </div>
      {problem && <p className="mt-1 text-[12.5px] text-stop">{problem}</p>}
    </div>
  );
}

/** Pay part of what is still owed with points, on its own (a delivered repair bill). */
export function UsePointsModal({ title, offer, due, sym, onClose, onSave }: { title: string; offer: PointsOffer; due: string; sym: string; onClose: () => void; /** returns what went wrong, or null */ onSave: (points: number) => Promise<string | null> }) {
  const [points, setPoints] = useState(() => pointsMost(offer, due).toString());
  const [on, setOn] = useState(true);
  const [err, setErr] = useState<string | null>(null); const [pending, start] = useTransition();
  const problem = !on || pointsProblem(offer, points, due) !== null;
  return (
    <Modal title={title} onClose={onClose}>
      <form className="flex flex-col gap-3 text-[14px]" onSubmit={(e) => { e.preventDefault(); if (!problem) start(async () => setErr(await onSave(Number(points)))); }}>
        <PointsRow offer={offer} due={due} on={on} points={points} sym={sym} onChange={(o, p) => { setOn(o); setPoints(p); }} />
        <div className="flex justify-between text-ink-soft"><span>Still due after this</span><span className="tabular-nums">{fmt(Decimal.max(new Decimal(due).minus(on ? pointsWorth(offer, points) : 0), 0).toFixed(2), sym)}</span></div>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="submit" variant="money" disabled={pending || problem}>{pending ? "Saving…" : `Use ${fmtPts(num(points))} points`}</Button></div>
      </form>
    </Modal>
  );
}
