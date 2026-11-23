import Link from "next/link";
import { Stat } from "@/components/ui";
import { AdminHeader, Box, Empty, Pill, Sub } from "@/components/admin/ui";
import { adminDashboard, describeActivity } from "@/lib/services/platform-overview";
import { companyCapacity } from "@/lib/services/platform";
import { days, inr, PER } from "@/lib/platform/admin-format";
import { fmtDateShort, fmtTime } from "@/lib/format";

export const dynamic = "force-dynamic";

const FIX: Record<string, { label: string; tab: string; money?: boolean }> = {
  payment: { label: "Record payment", tab: "plan", money: true },
  database: { label: "Update database", tab: "data" },
  plan: { label: "Change plan", tab: "plan" },
  pcs: { label: "See PCs", tab: "pcs" },
  open: { label: "Open", tab: "overview" },
};

const when = (d: string | Date) => {
  const t = new Date(d), now = new Date();
  if (t.toDateString() === now.toDateString()) return fmtTime(t);
  if (new Date(now.getTime() - 86_400_000).toDateString() === t.toDateString()) return "Yesterday";
  return fmtDateShort(t);
};

export default async function AdminHome() {
  const [d, cap] = await Promise.all([adminDashboard(), companyCapacity()]);
  const k = d.kpi;
  const today = new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
  const licence = cap.max == null ? `no company limit${cap.issuedTo ? ` (licensed to ${cap.issuedTo})` : ""}` : `${cap.used} of ${cap.max} companies allowed`;
  const month = new Date().toLocaleDateString("en-IN", { month: "long", timeZone: "Asia/Kolkata" });
  return (
    <div className="flex flex-col gap-3.5">
      <AdminHeader title="Dashboard" subtitle={`${today} · ${k.businesses} business${k.businesses === 1 ? "" : "es"} · ${licence}`} />
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Businesses" value={k.businesses} hint={k.newThisMonth ? `+${k.newThisMonth} this month` : "none new this month"} href="/admin/businesses" />
        <Stat label="Paying" value={k.paying} hint={`${inr(k.monthly)} / month`} tone="blue" href="/admin/businesses?status=paying" />
        <Stat label="On free trial" value={k.trial} hint={k.trialSoon ? `${k.trialSoon} end${k.trialSoon === 1 ? "s" : ""} this week` : "none ending this week"} href="/admin/businesses?status=trial" />
        <Stat label="Payment due" value={k.due} hint={k.due ? `${inr(k.outstanding)} outstanding` : "all paid up"} tone={k.due ? "red" : "neutral"} href="/admin/businesses?status=due" />
        <Stat label="Switched off" value={k.off} hint="Data kept" href="/admin/businesses?status=off" />
        <Stat label={`Collected in ${month}`} value={inr(k.collected)} hint={`${k.collectedCount} payment${k.collectedCount === 1 ? "" : "s"}`} tone="blue" href="/admin/payments" />
      </div>

      <div className="grid gap-3.5 xl:grid-cols-[1.55fr_1fr]">
        <div className="flex flex-col gap-3.5">
          <Box title={<>Needs attention {d.attention.length > 0 && <Pill tone="red">{d.attention.length}</Pill>}</>} link={{ href: "/admin/businesses", label: "All businesses" }}>
            {d.attention.length === 0 ? <Empty>Nothing needs you today: every business is paid up, every database is up to date and every PC has checked in.</Empty> : (
              <table className="dt">
                <thead><tr><th>Business</th><th>Why</th><th>Since</th><th /></tr></thead>
                <tbody>{d.attention.map((a, i) => {
                  const f = FIX[a.fix]!;
                  return (
                    <tr key={`${a.businessId}-${i}`}>
                      <td><Link href={`/admin/businesses/${a.businessId}`} className="font-semibold text-brand hover:underline">{a.business}</Link><Sub>{a.detail}</Sub></td>
                      <td><Pill tone={a.tone === "red" ? "red" : "soft"}>{a.why}</Pill></td>
                      <td className="whitespace-nowrap">{a.since ? fmtDateShort(a.since) : "—"}</td>
                      <td className="text-right"><Link href={`/admin/businesses/${a.businessId}?tab=${f.tab}`} className={`inline-flex h-7 items-center rounded-lg border px-2.5 text-[12.5px] font-semibold whitespace-nowrap ${f.money ? "border-accent bg-accent text-white hover:bg-accent-2" : "border-line bg-white hover:bg-zebra"}`}>{f.label}</Link></td>
                    </tr>
                  );
                })}</tbody>
              </table>
            )}
          </Box>
          <Box title="Renewing in the next 30 days" link={{ href: "/admin/payments", label: "Payments" }}>
            {d.renewing.length === 0 ? <Empty>No paid plan ends in the next 30 days.</Empty> : (
              <table className="dt">
                <thead><tr><th>Business</th><th>Plan</th><th>Paid until</th><th className="num">Amount</th></tr></thead>
                <tbody>{d.renewing.map((r) => (
                  <tr key={r.id}>
                    <td><Link href={`/admin/businesses/${r.id}`} className="font-semibold text-brand hover:underline">{r.name}</Link></td>
                    <td>{r.plan}</td>
                    <td>{fmtDateShort(r.sub.periodEnd)} · {days(r.sub.daysLeft)}</td>
                    <td className="num">{inr(r.price)}{r.period && <span className="text-ink-soft"> / {PER[r.period] ?? r.period}</span>}</td>
                  </tr>
                ))}</tbody>
              </table>
            )}
          </Box>
        </div>

        <div className="flex flex-col gap-3.5">
          <Box title="Payments in" link={{ href: "/admin/payments", label: "All payments" }}>
            {d.payments.length === 0 ? <Empty>No payments recorded yet.</Empty> : (
              <ul>{d.payments.map((p) => (
                <li key={p.id} className="flex items-center gap-3 border-t border-line-soft px-3.5 py-2 text-[13.5px] first:border-t-0">
                  <div className="min-w-0"><Link href={`/admin/businesses/${p.business_id}?tab=plan`} className="font-semibold hover:underline">{p.business}</Link><Sub>{METHOD[p.method] ?? p.method}{p.reference ? ` · ${p.reference}` : ""} · {p.periods} period{p.periods === 1 ? "" : "s"}</Sub></div>
                  <div className="ml-auto text-right"><b>{inr(p.amount)}</b><Sub>{when(p.paid_at)}</Sub></div>
                </li>
              ))}</ul>
            )}
          </Box>
          <Box title="Where the data lives" pad>
            <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-[13.5px]">
              {([["Own database", d.data.own, "bg-accent"], ["Main database", d.data.main, "bg-brand"], ["Offline (PCs)", d.data.offline, "bg-[#9AA8BF]"], ["Needs attention", d.data.attention, "bg-stop"]] as const).map(([label, n, dot]) => (
                <div key={label} className="flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${dot}`} />{label}<b className="ml-auto">{n}</b></div>
              ))}
            </div>
          </Box>
          <Box title="Recent activity" link={{ href: "/admin/activity", label: "Activity" }}>
            {d.activity.length === 0 ? <Empty>Nothing yet.</Empty> : (
              <ul>{d.activity.map((a) => (
                <li key={a.key} className="flex gap-3 border-t border-line-soft px-3.5 py-2 text-[13px] text-ink-soft first:border-t-0">
                  <div className="min-w-0"><b className="text-ink">{a.who ?? "System"}</b> {describeActivity(a)}{a.business && a.business_id > 0 && <> · <Link href={`/admin/businesses/${a.business_id}`} className="font-semibold text-ink hover:underline">{a.business}</Link></>}</div>
                  <span className="ml-auto shrink-0 text-[12px]">{when(a.created_at)}</span>
                </li>
              ))}</ul>
            )}
          </Box>
        </div>
      </div>
    </div>
  );
}

const METHOD: Record<string, string> = { upi: "UPI", bank: "Bank transfer", cash: "Cash", card: "Card", other: "Other" };
