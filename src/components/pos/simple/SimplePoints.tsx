"use client";
import Decimal from "decimal.js";
import { fmt } from "@/components/documents/money";
import { pointsMost, pointsProblem, pointsWorth, type PointsOffer } from "@/components/loyalty/UsePoints";
import { fmtPts } from "@/lib/loyalty-config";
import { useT } from "@/lib/i18n";
import { D } from "../types";

/** "Use points" on the Simple pay sheet: one big button takes the most allowed; − and + change it by the shop's step. */
export function SimplePointsRow({ offer, due, on, points, sym, onChange }: { offer: PointsOffer; due: string; on: boolean; points: string; sym: string; onChange: (on: boolean, points: string) => void }) {
  const t = useT();
  const most = pointsMost(offer, due);
  if (most.lte(0) && !on) return D(offer.balance).gt(0) && D(offer.balance).lt(offer.rules.minRedeem)
    ? <p className="mb-3 text-center text-[15px] text-ink-soft">⭐ {t("{points} points. They can be used from {min} points.", { points: fmtPts(offer.balance), min: fmtPts(offer.rules.minRedeem) })}</p> : null;
  const step = (by: number) => onChange(true, Decimal.max(Decimal.min(D(points).plus(by), most), offer.rules.redeemStep).toString());
  const round = "h-12 w-14 shrink-0 rounded-xl bg-white text-[24px] font-bold text-brand ring-1 ring-line active:scale-95 disabled:opacity-40";
  return (
    <div className={`mb-3 rounded-2xl ring-1 ${on ? "bg-brand-soft ring-accent" : "bg-white ring-line"}`}>
      <button type="button" aria-pressed={on} onClick={() => onChange(!on, most.toString())} className="flex w-full items-center gap-3 px-4 py-3 text-left">
        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[18px] ${on ? "bg-accent text-white" : "bg-white ring-1 ring-line"}`}>{on ? "✓" : ""}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-[16px] font-semibold">⭐ {t("Use points")}</span>
          <span className="block text-[14px] text-ink-soft">{t("Has {points}. Up to {most} here = {amount}", { points: fmtPts(offer.balance), most: fmtPts(most), amount: fmt(pointsWorth(offer, most.toString()).toFixed(2), sym) })}</span>
        </span>
        {on && <span className="shrink-0 text-[18px] font-bold tabular-nums">−{fmt(pointsWorth(offer, points).toFixed(2), sym)}</span>}
      </button>
      {on && (
        <div className="flex items-center gap-2 px-4 pb-3">
          <button type="button" aria-label={t("Fewer points")} disabled={D(points).lte(offer.rules.redeemStep)} onClick={() => step(-offer.rules.redeemStep)} className={round}>−</button>
          <input type="number" inputMode="decimal" min={0} step={offer.rules.redeemStep} value={points} onChange={(e) => onChange(true, e.target.value)} onFocus={(e) => e.target.select()} aria-label={t("Points to use")}
            className="h-12 min-w-0 flex-1 rounded-xl border border-line bg-white px-3 text-center text-[22px] font-bold tabular-nums !outline-none focus:border-accent" />
          <button type="button" aria-label={t("More points")} disabled={D(points).gte(most)} onClick={() => step(offer.rules.redeemStep)} className={round}>+</button>
        </div>
      )}
      {on && pointsProblem(offer, points, due) && <p role="alert" className="px-4 pb-3 text-center text-[15px] font-semibold text-stop">{t("Use at most {most} points, in steps of {step}", { most: fmtPts(most), step: fmtPts(offer.rules.redeemStep) })}</p>}
    </div>
  );
}
