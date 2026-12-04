/**
 * docs/37 §12.6 — e-invoices used against what is included this period (Quikpair's provider only): a bar and a plain
 * line. Shown on the company's Settings card and Super admin's Charges card.
 */
import type { ChargeSummary } from "@/lib/uae/charges";
import { nextPeriodStart } from "@/lib/uae/charges";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "December 2026" / "2026" */
export function periodLabel(p: string, long = true) {
  if (/^\d{4}$/.test(p)) return p;
  const [y, m] = p.split("-").map(Number) as [number, number];
  return long ? `${new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-GB", { month: "long", timeZone: "UTC" })} ${y}` : `${MONTHS[m - 1]} ${y}`;
}
const resets = (p: string) => { const [y, m] = nextPeriodStart(p).split("-").map(Number) as [number, number, number]; return `${MONTHS[m - 1]}${/^\d{4}$/.test(p) ? ` ${y}` : ""}`; };

export function UsageBar({ c }: { c: ChargeSummary }) {
  if (c.allowed === null) return <p className="text-[12.5px] text-ink-soft">{c.sent} sent in {periodLabel(c.period)} · no limit</p>;
  if (c.allowed === 0) return <p className="text-[12.5px] text-ink-soft">{c.sent} e-invoice{c.sent === 1 ? "" : "s"} sent in {periodLabel(c.period)}</p>;
  const pct = c.allowed > 0 ? Math.min(100, Math.round((c.sent / c.allowed) * 100)) : c.sent > 0 ? 100 : 0;
  const red = c.state === "full" || c.state === "over";
  return (
    <div>
      <div className="h-2 overflow-hidden rounded bg-[#E6ECF5]"><div className={`h-full ${red ? "bg-stop" : "bg-accent"}`} style={{ width: `${pct}%` }} /></div>
      <p className="mt-1 text-[12.5px] text-ink-soft">
        {c.sent} of {c.allowed} used in {periodLabel(c.period)}
        {c.added > 0 && <> ({c.included} included + {c.added} added)</>} · starts again 1 {resets(c.period)}
      </p>
    </div>
  );
}

/** What the company is told (Settings card). */
export function UsageNotice({ c }: { c: ChargeSummary }) {
  const extra = Number(c.price) > 0 ? `AED ${c.price} each` : "free";
  if (c.state === "warn") return <p className="rounded-md border border-[#c9d9f8] bg-brand-soft px-3 py-2 text-[12.5px] text-accent-2">You have used {c.usedPct}% of your e-invoices for {periodLabel(c.period)}. {c.hold ? "When they run out, new bills wait until Quikpair adds more." : `Extra bills are ${extra}.`} Ask Quikpair support for more bills.</p>;
  if (c.state !== "full" && c.state !== "over") return null;
  if (c.hold) return <p className="rounded-md border border-[#f3c6c6] bg-stop-soft px-3 py-2 text-[12.5px] text-stop"><b>All e-invoices for {periodLabel(c.period)} are used.</b> New bills to businesses wait and are not sent yet — ask Quikpair support to add bills; they go by themselves once added.</p>;
  if (c.allowed === 0) return <p className="text-[12.5px] text-ink-soft">Each e-invoice is {extra}{c.extra > 0 ? ` — ${c.extra} so far this period (AED ${c.extraCharge})` : ""}.</p>;
  return <p className="rounded-md border border-[#f3c6c6] bg-stop-soft px-3 py-2 text-[12.5px] text-stop"><b>All e-invoices for {periodLabel(c.period)} are used.</b> New bills still go — extra bills are {extra}{c.extra > 0 ? ` (${c.extra} so far, AED ${c.extraCharge})` : ""}.</p>;
}
