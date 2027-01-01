import { fmtPts, loyaltyWords, type PrintLoyalty } from "@/lib/loyalty-config";

/** modules/loyalty.md §10: "You used 300 points, earned 2 · balance 1,302" — the one points line of every printed bill and receipt. */
export function LoyaltyWords({ loyalty }: { loyalty: PrintLoyalty }) {
  const w = loyaltyWords(loyalty);
  if (!w) return null;
  return <>You {w.used && <>used <b>{w.used}</b></>}{w.used && w.earned && " points, "}{w.earned && <>earned <b>{w.earned}</b></>}{w.used && w.earned ? "" : " points"} · balance <b>{fmtPts(loyalty.balance)}</b></>;
}
