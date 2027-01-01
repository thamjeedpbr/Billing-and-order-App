import { desc, eq } from "drizzle-orm";
import { requireSession, can } from "@/lib/auth/session";
import { getControlDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { Alert, Card, PageHeader } from "@/components/ui";
import { SubBadge } from "@/components/admin/SubBadge";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { companyPrice, locationLimit } from "@/lib/platform/subscription";
import { inr, priceLabel } from "@/lib/platform/admin-format";

/**
 * Settings › Subscription: this business's plan, how long it is paid for and its payments (docs/19 §3). Open to every
 * signed-in user — it is where the "plan ended" banner leads, also while read-only.
 */
export const dynamic = "force-dynamic";

export default async function SubscriptionPage() {
  const session = await requireSession();
  const bid = session.business!.id;
  const db = await getControlDb(); // plans and payments are in the control database (docs/20)
  const [row] = await db.select({ sub: s.subscriptions, plan: s.plans }).from(s.subscriptions).innerJoin(s.plans, eq(s.plans.id, s.subscriptions.planId)).where(eq(s.subscriptions.businessId, bid));
  const payments = row && can(session, "account.view") ? await db.select().from(s.subscriptionPayments).where(eq(s.subscriptionPayments.subscriptionId, row.sub.id)).orderBy(desc(s.subscriptionPayments.paidAt)).limit(24) : [];
  const st = session.sub;
  const pays = row ? companyPrice(row.plan, row.sub) : null;
  return (
    <div>
      <PageHeader title="Subscription" subtitle="Your plan with us" />
      {st?.source === "licence" ? (
        // the desktop app: this PC's licence (docs/19 §6)
        <Card className="flex max-w-xl flex-col gap-2">
          <h2 className="flex items-center gap-2 font-bold">{st.planName ?? "Licence"} <SubBadge state={st.state} /></h2>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-[12.5px]">
            <div><dt className="text-ink-soft">Renews (online) by</dt><dd className="font-medium">{st.periodEnd ? fmtDate(st.periodEnd) : "—"}</dd></div>
            <div><dt className="text-ink-soft">Read-only after</dt><dd className="font-medium">{st.graceUntil ? fmtDate(st.graceUntil) : "—"}</dd></div>
          </dl>
          <p className="text-[12px] text-ink-soft">The licence renews by itself whenever this PC is online.</p>
        </Card>
      ) : !row || !st || st.state === "unmanaged" ? <Alert tone="info">No plan is set for this business — everything is available, with up to {locationLimit(st)} locations.</Alert> : (
        <div className="grid gap-3 lg:grid-cols-2">
          <Card className="flex flex-col gap-2">
            <h2 className="flex items-center gap-2 font-bold">{row.plan.name} <SubBadge state={st.state} /></h2>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-[12.5px]">
              <div><dt className="text-ink-soft">{st.state === "trial" ? "Trial ends" : "Paid until"}</dt><dd className="font-medium">{row.sub.periodEnd ? fmtDate(row.sub.periodEnd) : "no end"}</dd></div>
              <div><dt className="text-ink-soft">Read-only after</dt><dd className="font-medium">{st.graceUntil ? fmtDate(st.graceUntil) : "—"}</dd></div>
              <div><dt className="text-ink-soft">Your price</dt><dd className="font-medium">{priceLabel(companyPrice(row.plan, row.sub).price, companyPrice(row.plan, row.sub).period)}{pays?.shops && pays.shops.charged > 0 && <span className="block font-normal text-ink-soft">{inr(pays.shops.base)} + {pays.shops.charged} extra shop{pays.shops.charged === 1 ? "" : "s"} × {inr(pays.shops.each)}</span>}</dd></div>
              <div><dt className="text-ink-soft">PCs allowed</dt><dd className="font-medium">{row.sub.devicesAllowed}</dd></div>
              <div><dt className="text-ink-soft">Users / locations</dt><dd className="font-medium">{row.plan.features.maxUsers ?? "∞"} / {locationLimit(st)}</dd></div>
            </dl>
            {st.readOnly && <Alert>Read-only: you can view, print and export everything, but new entries are paused until the plan is renewed.</Alert>}
            <p className="text-[12px] text-ink-soft">To renew or change the plan, contact us — payments are recorded here once received.</p>
          </Card>
          {payments.length > 0 && (
            <Card>
              <h2>Payments</h2>
              <table className="dt"><thead><tr><th>Paid on</th><th className="num">Amount</th><th>Method</th><th>Paid until</th></tr></thead>
                <tbody>{payments.map((p) => <tr key={p.id}><td>{fmtDate(p.paidAt)}</td><td className="num">{fmt(p.amount, "₹")}</td><td>{p.method}</td><td>{p.periodEndAfter ? fmtDate(p.periodEndAfter) : "—"}</td></tr>)}</tbody></table>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
