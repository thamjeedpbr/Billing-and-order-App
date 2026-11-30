import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb, schema as s } from "@/lib/db/client";
import { setDisplayCurrency } from "@/lib/format";
import { fmt } from "@/components/documents/money";
import { ShopHeader } from "@/components/public/PublicShop";
import { publicShop } from "@/lib/services/public-docs";
import { PUBLIC_TOKEN_RE, businessOfPublicToken, withBusiness } from "@/lib/db/tenant";
import { dealFigures, ENTRY_LABEL, investorFigures, investorStatement } from "@/lib/services/investment-reports";
import type { Session } from "@/lib/auth/session";

/**
 * modules/investments.md Phase 5 — the investor's read-only investment statement (magic link, no login). Their money
 * with us (free, locked, in deals), each deal they are in with what its stock has done and their share of the profit,
 * and every movement of their investment money. Only their own figures: never other investors' names or amounts, and
 * not the shop's share. The business rotates the link to stop older ones; the module being switched off closes it.
 */
export const dynamic = "force-dynamic";
export const metadata = { title: "Investment statement", robots: { index: false, follow: false } };

const STATUS: Record<string, string> = { open: "In stock", settled: "Settled" };

async function InvestorStatementPage({ token }: { token: string }) {
  const db = await getDb();
  const [inv] = await db.select().from(s.investors).where(eq(s.investors.publicToken, token));
  if (!inv) notFound();
  const b = await db.query.businesses.findFirst({ where: eq(s.businesses.id, inv.businessId) });
  if (!b || !(b.enabledModules as Record<string, boolean> | null)?.investments) notFound();
  const [contact] = await db.select({ name: s.contacts.displayName, mobile: s.contacts.mobile, active: s.contacts.isActive }).from(s.contacts).where(and(eq(s.contacts.id, inv.contactId), eq(s.contacts.businessId, b.id)));
  if (!contact?.active) notFound();
  setDisplayCurrency(b);
  // the services read the business from the session; a public page has only the business
  const session = { business: b } as unknown as Session;
  const tz = b.timeZone ?? "Asia/Kolkata";
  const sym = b.currencySymbol;
  const [figs, deals, st, shop] = await Promise.all([
    investorFigures(db, session).then((all) => all.find((x) => x.id === inv.id)),
    dealFigures(db, session, { investorId: inv.id, status: "live", tz }),
    investorStatement(db, session, inv.id, { tz }),
    publicShop(b.id, {}),
  ]);
  if (!figs) notFound();
  const dayFmt = new Intl.DateTimeFormat("en-IN", { timeZone: tz, day: "2-digit", month: "short", year: "numeric" });
  const stampFmt = new Intl.DateTimeFormat("en-IN", { timeZone: tz, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const profit = new Decimal(figs.profitPaid).plus(figs.profitSoFar).toFixed(2);
  const lines = [...st.lines].reverse();

  return (
    <div className="mx-auto max-w-3xl sm:px-4 print:max-w-none print:px-0">
      <article className="-mt-4 overflow-hidden bg-white shadow-[var(--shadow)] sm:mt-0 sm:rounded-2xl sm:border sm:border-line print:rounded-none print:border-0 print:shadow-none">
        <ShopHeader business={{ name: b.name, logoUrl: b.logoUrl, taxLabel1: b.taxLabel1, taxNumber1: b.taxNumber1, countryId: b.countryId }} shop={shop} waText={`Hello ${b.name}, this is ${contact.name} — about my investment statement`} />

        <section className="bg-gradient-to-br from-[#1f45d1] to-[#1e3a8a] px-4 pb-5 pt-4 text-white sm:px-6 print:bg-none print:text-ink">
          <div className="text-[11px] font-semibold uppercase tracking-[.12em] text-white/75 print:text-ink-soft">Investment statement for</div>
          <div className="text-[15px] font-semibold">{contact.name}</div>
          <div className="mt-3 text-[11px] uppercase tracking-[.12em] text-white/75 print:text-ink-soft">Your money with us</div>
          <div className="text-[30px] font-bold tabular-nums leading-tight">{fmt(figs.wallet, sym)}</div>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[["In deals", figs.invested], ["Locked", figs.locked], ["Free", figs.free], ["Your profit", profit]].map(([l, v]) => (
              <div key={l} className="rounded-lg bg-white/10 px-3 py-2 print:border print:border-line"><div className="text-[11px] text-white/75 print:text-ink-soft">{l}</div><div className="text-[15px] font-semibold tabular-nums">{fmt(v!, sym)}</div></div>
            ))}
          </div>
          <p className="mt-2 text-[11.5px] text-white/80 print:text-ink-soft">{fmt(figs.profitPaid, sym)} profit paid into your wallet · {fmt(figs.profitSoFar, sym)} so far on deals still selling, paid when each one settles.</p>
        </section>

        <section className="px-4 py-4 sm:px-6">
          <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-ink-soft">Your deals</h2>
          {deals.length ? <ul className="flex flex-col gap-2">{deals.map((d) => { const my = d.stakes.find((x) => x.investorId === inv.id)!; return (
            <li key={d.id} className="rounded-xl border border-line-soft px-3 py-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0"><div className="font-mono text-[12.5px] font-semibold">{d.dealNo}</div><div className="text-[12.5px]">{d.products}</div><div className="text-[11px] text-ink-soft">{dayFmt.format(new Date(d.createdAt))}{d.settledAt ? ` · settled ${dayFmt.format(new Date(d.settledAt))}` : ""}</div></div>
                <span className={`rounded-md px-2 py-0.5 text-[11.5px] font-medium ${d.status === "settled" ? "bg-green-50 text-green-800" : "bg-brand-soft text-brand"}`}>{STATUS[d.status] ?? d.status}</span>
              </div>
              <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[12.5px] sm:grid-cols-4">
                <div><dt className="text-ink-soft">Your money</dt><dd className="tabular-nums">{fmt(my.amount, sym)} <span className="text-ink-soft">({my.stake}%)</span></dd></div>
                <div><dt className="text-ink-soft">Sold</dt><dd className="tabular-nums">{Number(d.unitsSold)} of {Number(d.unitsIn)}</dd></div>
                <div><dt className="text-ink-soft">Profit on the stock</dt><dd className="tabular-nums">{fmt(d.profit, sym)}</dd></div>
                <div><dt className="text-ink-soft">Your share ({my.sharePct}%)</dt><dd className="font-semibold tabular-nums text-accent-2">{fmt(my.profit, sym)}{d.status === "open" ? " so far" : ""}</dd></div>
              </dl>
            </li>); })}</ul> : <p className="text-[12.5px] text-ink-soft">Your money is not in a deal yet.</p>}
        </section>

        <section className="border-t border-line-soft px-4 py-4 sm:px-6">
          <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-ink-soft">Movements</h2>
          {lines.length ? <table className="w-full text-[12.5px]"><tbody className="divide-y divide-line-soft">{lines.map((l) => (
            <tr key={l.id}>
              <td className="py-1.5 pr-2 tabular-nums text-ink-soft">{dayFmt.format(new Date(l.at))}</td>
              <td className="py-1.5 pr-2">{ENTRY_LABEL[l.kind] ?? l.kind}{l.dealNo && <span className="font-mono text-ink-soft"> · {l.dealNo}</span>}</td>
              <td className="py-1.5 text-right font-semibold tabular-nums">{fmt(l.amount, sym)}</td>
            </tr>))}</tbody></table> : <p className="text-[12.5px] text-ink-soft">Nothing yet.</p>}
          <p className="mt-3 text-[11px] text-ink-soft">Money you add and take out shows on your account statement from {b.name}.</p>
        </section>
        <p className="px-4 pb-4 text-center text-[11px] text-ink-soft sm:px-6">System-generated statement from {b.name}. Generated {stampFmt.format(new Date())}.</p>
      </article>
    </div>
  );
}

/** The link carries its business (`<id>-…`): render against that business's database (docs/20 §2). */
export default async function PublicInvestorStatement({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!PUBLIC_TOKEN_RE.test(token)) notFound();
  return withBusiness(businessOfPublicToken(token), () => InvestorStatementPage({ token }));
}
