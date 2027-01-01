import { fmtPts } from "@/lib/loyalty-config";

/**
 * A customer's points next to their name on the POS (modules/loyalty.md §6): " · 1,393 pts", or " · 60 pts (use from
 * 100)" while below the redeem minimum. Nothing when the module is off (points = null) or for the walk-in customer.
 */
export function PointsTag({ points, min, bare }: { points: string | null | undefined; min: number | null | undefined; bare?: boolean }) {
  if (points == null) return null;
  const n = Number(points);
  const below = min != null && n < min;
  return (
    <span title={below ? `Can pay with points from ${fmtPts(min!)} points` : "Loyalty points"}>
      {bare ? "" : " · "}<span className={n < 0 ? "text-stop" : below ? "" : "font-semibold text-accent"}>{fmtPts(points)} pts</span>
      {below && n > 0 && <span className="text-ink-soft"> (use from {fmtPts(min!)})</span>}
    </span>
  );
}
