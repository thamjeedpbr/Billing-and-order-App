import Link from "next/link";
import { can, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { Card, Stat, STAT_STRIP } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { fmtPts, loyaltySettings } from "@/lib/loyalty-config";
import { loyaltyOverview } from "@/lib/services/loyalty";
import { LoyaltyActions } from "./LoyaltyActions";

const KIND: Record<string, { label: string; cls: string }> = {
  earn: { label: "Earned", cls: "bg-brand-soft text-accent" },
  redeem: { label: "Spent", cls: "bg-zebra text-ink-soft" },
  to_wallet: { label: "To wallet", cls: "bg-zebra text-ink-soft" },
  adjust: { label: "Adjusted", cls: "bg-brand-soft text-accent" },
  expire: { label: "Expired", cls: "bg-stop-soft text-stop" },
};

/** Customer › Loyalty (modules/loyalty.md §10, mock-up docs/mockups/loyalty.html §2). */
export async function LoyaltyTab({ session, contactId, name, member }: { session: Session; contactId: number; name: string; member: boolean }) {
  const db = await getDb();
  const tz = session.business!.timeZone;
  const sym = session.business!.currencySymbol ?? "";
  const cfg = loyaltySettings(session.business!.settings as Record<string, unknown>);
  const o = await loyaltyOverview(db, session.business!.id, contactId, { tz });
  const bal = Number(o.balance);
  const value = bal > 0 && cfg.pointValue > 0 ? `worth ${sym}${(bal * cfg.pointValue).toFixed(2)}` : undefined;
  const canRedeem = bal >= cfg.minRedeem && bal > 0;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {cfg.who === "members" && <span className={`rounded-full px-2.5 py-1 text-[12.5px] font-semibold ${member ? "bg-accent text-white" : "bg-zebra text-ink-soft"}`}>{member ? "Loyalty member" : "Not a member — earns nothing"}</span>}
        {!cfg.startedAt && <span className="text-[12.5px] text-ink-soft">Points start once the rates are saved in Settings › Loyalty.</span>}
        <span className="flex-1" />
        {can(session, "loyalty.adjust") && <LoyaltyActions contactId={contactId} name={name} balance={o.balance} membersOnly={cfg.who === "members"} member={member} />}
      </div>
      <div className={`grid grid-cols-2 gap-2 lg:grid-cols-4 ${STAT_STRIP}`}>
        <Stat label="Points now" value={<span className={bal < 0 ? "text-stop" : "text-accent"}>{fmtPts(o.balance)}</span>} hint={value ?? (bal < 0 ? "below zero: points returned after they were spent" : undefined)} tone="blue" />
        <Stat label="Earned this year" value={fmtPts(o.earnedThisYear)} hint={`on ${o.earnBills} bill${o.earnBills === 1 ? "" : "s"}`} />
        <Stat label="Spent this year" value={fmtPts(Number(o.spentThisYear) + Number(o.toWalletThisYear))} hint={Number(o.toWalletThisYear) > 0 ? `${fmtPts(o.toWalletThisYear)} to wallet` : undefined} />
        <Stat label="Can redeem" value={canRedeem ? "Yes" : "Not yet"} hint={canRedeem ? `from ${fmtPts(cfg.minRedeem)} points` : `needs ${fmtPts(cfg.minRedeem)} points`} />
      </div>
      <Card className="!p-0">
        {o.history.length === 0 ? <p className="px-3 py-4 text-[13px] text-ink-soft">No points yet. {name} earns points on bills made from now on.</p> : (
          <table className="w-full text-[13.5px]">
            <thead><tr className="bg-zebra text-left text-[12.5px] text-ink-soft"><th className="px-3 py-2 font-medium">Date</th><th className="px-3 py-2 font-medium">What</th><th className="px-3 py-2 font-medium">From</th><th className="px-3 py-2 font-medium">Note</th><th className="px-3 py-2 text-right font-medium">Points</th><th className="px-3 py-2 text-right font-medium">Balance</th></tr></thead>
            <tbody>
              {o.history.map((h) => {
                const k = KIND[h.kind] ?? { label: h.kind, cls: "bg-zebra" };
                const p = Number(h.points);
                const label = h.kind === "earn" && p < 0 ? { label: "Taken back", cls: "bg-stop-soft text-stop" } : h.kind === "adjust" ? { ...k, label: p >= 0 ? "Added" : "Deducted" } : h.kind === "redeem" && p > 0 ? { label: "Given back", cls: "bg-brand-soft text-accent" } : k;
                return (
                  <tr key={h.id} className="border-t border-line-soft">
                    <td className="whitespace-nowrap px-3 py-2">{fmtDate(h.date, tz)}</td>
                    <td className="px-3 py-2"><span className={`rounded-full px-2 py-0.5 text-[12px] font-semibold ${label.cls}`}>{label.label}</span></td>
                    <td className="px-3 py-2">{h.docId ? <><Link href={`/sales/${h.docId}`} className="text-accent hover:underline">{h.docNo ?? `#${h.docId}`}</Link>{h.jobId && <span className="text-ink-soft"> · Repair <Link href={`/repairs/${h.jobId}`} className="text-accent hover:underline">{h.jobNo}</Link></span>}</> : h.by ? <span className="text-ink-soft">by {h.by}</span> : null}</td>
                    <td className="px-3 py-2 text-ink-soft">{h.note}</td>
                    <td className={`px-3 py-2 text-right tabular-nums font-semibold ${p > 0 ? "text-accent" : p < 0 ? "text-stop" : ""}`}>{p > 0 ? "+" : ""}{fmtPts(h.points)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtPts(h.balance)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
