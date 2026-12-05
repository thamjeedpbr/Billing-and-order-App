import { Fragment } from "react";
import { setDisplayCurrency } from "@/lib/format";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { getDb, schema as s } from "@/lib/db/client";
import { contactByToken, contactLedger, type LedgerRow } from "@/lib/services/ledger";
import { fmt } from "@/components/documents/money";
import { CopyUpi, StatementToolbar } from "@/components/contacts/PublicStatementActions";
import { ContactShopCard, ShopHeader } from "@/components/public/PublicShop";
import { publicShop, publicUpi } from "@/lib/services/public-docs";
import { PUBLIC_TOKEN_RE, businessOfPublicToken, withBusiness } from "@/lib/db/tenant";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";

/**
 * Public statement (magic link) — modules/contacts.md §Sharing. Read-only, no login; the token is a 26-char ULID that
 * the business can rotate. Period presets fold everything earlier into the opening balance; the closing balance is
 * always the full balance. "Pay via UPI" appears when the business has a UPI id on a payment account.
 * Phone first: most people open this from a WhatsApp message — balance and Pay up top, transactions as cards.
 */
export const dynamic = "force-dynamic";
export const metadata = { title: "Account statement", robots: { index: false, follow: false } };

const LABEL: Record<string, string> = { sale: "Invoice", sale_return: "Credit note", purchase: "Bill", purchase_return: "Debit note", payment: "Payment", refund: "Refund", investment: "Investment", journal: "Journal" };
const PERIODS = [["3m", "3 months"], ["6m", "6 months"], ["fy", "This FY"], ["all", "All time"]] as const;
const SHOW_STEP = 100, MAX_SHOWN = 1000;

async function PublicStatementPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { token } = await params; const sp = await searchParams;
  if (!PUBLIC_TOKEN_RE.test(token)) notFound();
  const c = await contactByToken(token);
  if (!c || !c.isActive) notFound();
  const db = await getDb();
  const [b, shop, upiId] = await Promise.all([
    db.query.businesses.findFirst({ where: eq(s.businesses.id, c.businessId) }),
    publicShop(c.businessId, { contactId: c.id }),
    publicUpi(c.businessId),
  ]);
  setDisplayCurrency(b);
  const kind = (typeof sp.as === "string" && sp.as === "supplier") || c.kind === "supplier" ? "supplier" : "customer";
  const customer = kind === "customer";
  const tz = b?.timeZone ?? "Asia/Kolkata";

  // Dates on the shop's clock (the server runs in UTC).
  const dayFmt = new Intl.DateTimeFormat("en-IN", { timeZone: tz, day: "2-digit", month: "short", year: "numeric" });
  const monthFmt = new Intl.DateTimeFormat("en-IN", { timeZone: tz, month: "long", year: "numeric" });
  const stampFmt = new Intl.DateTimeFormat("en-IN", { timeZone: tz, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const isoFmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz });
  const day = (v: string | Date) => dayFmt.format(new Date(v));
  const dateOnly = (v: string) => dayFmt.format(new Date(`${v}T12:00:00Z`)); // a plain YYYY-MM-DD, not an instant

  // period: ?p=3m (default) | 6m | fy | all, or explicit from/to
  const custom = typeof sp.from === "string" && !!sp.from;
  const p = custom ? "custom" : typeof sp.p === "string" && PERIODS.some(([k]) => k === sp.p) ? sp.p : "3m";
  const todayIso = isoFmt.format(new Date());
  const [ty, tm] = todayIso.split("-").map(Number) as [number, number];
  const monthsBack = (n: number) => { const d = new Date(Date.UTC(ty, tm - 1 - n, 1)); return d.toISOString().slice(0, 10); };
  const fyStartMonth = b?.fyStartMonth ?? 4;
  const fyStart = `${tm >= fyStartMonth ? ty : ty - 1}-${String(fyStartMonth).padStart(2, "0")}-01`;
  const from = custom ? (sp.from as string) : p === "6m" ? monthsBack(6) : p === "fy" ? fyStart : p === "all" ? undefined : monthsBack(3);
  const to = typeof sp.to === "string" && sp.to ? sp.to : undefined;

  const items = sp.view === "items"; // item wise: each bill's lines under it
  // the latest `n` entries (100, then 100 more per "Show older", at most MAX_SHOWN), paged in SQL; the opening,
  // billed / paid totals and closing are still the whole period's
  const n = Math.min(Math.max(Math.round((Number(sp.n) || SHOW_STEP) / SHOW_STEP) * SHOW_STEP, SHOW_STEP), MAX_SHOWN);
  const ledger = await contactLedger(db, c.id, kind, { from, to, items, page: { last: n } });
  const sym = b?.currencySymbol ?? "₹"; const closing = Number(ledger.closing);
  const debit = Number(ledger.debit), credit = Number(ledger.credit);
  // older entries not shown: the bottom line is the balance just before the oldest one shown
  const first = ledger.rows[0]; const partial = !!first && ledger.rows.length < ledger.total;
  const before = partial ? Number(first.balance) - Number(first.debit || 0) + Number(first.credit || 0) : Number(ledger.opening);
  // links keep the side and the bill wise / item wise choice; an empty value drops the key
  const link = (q: Record<string, string>) => `/s/${token}?${new URLSearchParams(Object.entries({ ...(c.kind === "both" ? { as: kind } : {}), ...(items ? { view: "items" } : {}), ...q }).filter(([, v]) => v)).toString()}`;
  const qtyText = (l: NonNullable<LedgerRow["lines"]>[number]) => `${Number(l.qty)}${l.unit ? ` ${l.unit}` : ""}`;
  const upiUrl = customer && closing > 0.005 && upiId ? `upi://pay?${new URLSearchParams({ pa: upiId, pn: b?.name ?? "", am: closing.toFixed(2), cu: b?.currencyCode ?? "INR", tn: `Payment to ${b?.name ?? ""} - ${c.displayName}` }).toString()}` : null;

  // Balance wording, from the reader's side: a customer owes / has an advance; a supplier is owed / owes back.
  const state = closing > 0.005 ? "due" : closing < -0.005 ? "credit" : "settled";
  const headline = state === "settled" ? "All settled" : customer ? (state === "due" ? "Balance due" : "Advance with us") : state === "due" ? "We owe you" : "You owe us";
  const tone = state === "settled" ? "green" : customer ? (state === "due" ? "amber" : "green") : state === "due" ? "blue" : "amber";
  const HERO = { amber: "from-[#b45309] to-[#92400e]", green: "from-[#15803d] to-[#166534]", blue: "from-[#1f45d1] to-[#1e3a8a]" }[tone];
  const waText = `Hello ${b?.name ?? ""}, this is ${c.displayName} — about my statement`;
  const periodLabel = from ? `${dateOnly(from)} – ${to ? dateOnly(to) : "today"}` : "All time";

  // Newest first, like a bank app. The ledger is built oldest-first (running balance), so each row's balance is still
  // the balance right after that entry; the closing balance sits on top and the opening balance at the bottom.
  const recent = [...ledger.rows].reverse();
  // Transactions grouped by month for the phone list.
  const groups: Array<{ month: string; rows: LedgerRow[] }> = [];
  for (const r of recent) { const m = monthFmt.format(new Date(r.at)); const g = groups.at(-1); if (g && g.month === m) g.rows.push(r); else groups.push({ month: m, rows: [r] }); }
  const title = (r: LedgerRow) => `${LABEL[r.kind] ?? r.kind}${r.ref ? ` ${r.ref}` : ""}`;
  const isIn = (r: LedgerRow) => Number(r.credit || 0) > 0; // money received / credited reduces what is owed
  const period: Record<string, string> = custom ? { from: from ?? "", to: to ?? "" } : { p };
  // "Show older" lands on the first entry it adds (the phone list and the table each have their own anchor)
  const olderStart = n > SHOW_STEP ? recent[n - SHOW_STEP] : undefined;
  const olderBar = (hash: string) => partial ? (
    <div className="my-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[12.5px] text-ink-soft print:hidden">
      <span>Showing the latest {ledger.rows.length.toLocaleString("en-IN")} of {ledger.total.toLocaleString("en-IN")} entries</span>
      {n < MAX_SHOWN
        ? <a href={`${link({ ...period, n: String(n + SHOW_STEP) })}#${hash}`} className="rounded-lg border border-line bg-white px-3 py-1.5 font-semibold text-brand hover:bg-zebra">Show {Math.min(SHOW_STEP, ledger.total - ledger.rows.length)} older</a>
        : <span>— choose dates to see older ones</span>}
    </div>
  ) : null;

  return (
    <div className="mx-auto max-w-3xl sm:px-4 print:max-w-none print:px-0">
      <article className="-mt-4 overflow-hidden bg-white shadow-[var(--shadow)] sm:mt-0 sm:rounded-2xl sm:border sm:border-line print:rounded-none print:border-0 print:shadow-none">
        <ShopHeader business={{ name: b?.name ?? "", logoUrl: b?.logoUrl, taxLabel1: b?.taxLabel1, taxNumber1: b?.taxNumber1, countryId: b?.countryId }} shop={shop} waText={waText} />

        {/* Balance */}
        <section className={`bg-gradient-to-br ${HERO} px-4 pb-5 pt-4 text-white sm:px-6 print:bg-none print:text-ink`}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11px] font-semibold uppercase tracking-[.12em] text-white/75 print:text-ink-soft">Statement for</div>
              <div className="truncate text-[15px] font-semibold">{c.displayName}</div>
              {c.mobile && <div className="text-[12px] tabular-nums text-white/75 print:text-ink-soft">{showPhone(c.mobile, businessCountry(b))}</div>}
            </div>
            <span className="shrink-0 rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-semibold print:border print:border-line">{customer ? "Customer" : "Supplier"}</span>
          </div>
          <div className="mt-5 text-[12px] font-medium text-white/80 print:text-ink-soft">{headline}</div>
          <div className="text-[38px] font-bold leading-tight tracking-tight tabular-nums sm:text-[44px]">{state === "settled" ? fmt(0, sym) : fmt(Math.abs(closing), sym)}</div>
          <div className="text-[12px] text-white/75 print:text-ink-soft">Live balance as of {stampFmt.format(new Date())}</div>

          {upiUrl && (
            <div className="mt-4 print:hidden">
              <a href={upiUrl} className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-white text-[15px] font-bold text-[#92400e] shadow-sm hover:bg-white/95 sm:w-auto sm:px-8">
                Pay {fmt(closing, sym)} via UPI
              </a>
              <div className="mt-2 flex flex-wrap items-center gap-1 text-[12px] text-white/80">Or pay to UPI ID <CopyUpi upiId={upiId!} /></div>
            </div>
          )}
        </section>

        <div className="px-4 py-4 sm:px-6">
          {/* Period */}
          <div className="print:hidden">
            <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
              {PERIODS.map(([k, l]) => (
                <a key={k} href={link({ p: k })} aria-current={p === k ? "true" : undefined}
                  className={`shrink-0 rounded-full border px-3.5 py-1.5 text-[12.5px] font-semibold ${p === k ? "border-brand bg-brand text-white" : "border-line bg-white text-ink-soft hover:text-ink"}`}>{l}</a>
              ))}
              {c.kind === "both" && <a href={link({ p: p === "custom" ? "3m" : p, as: customer ? "supplier" : "customer" })} className="shrink-0 rounded-full border border-dashed border-line px-3.5 py-1.5 text-[12.5px] font-semibold text-ink-soft hover:text-ink">View as {customer ? "supplier" : "customer"}</a>}
            </div>
            <div className="mt-2 inline-flex rounded-lg border border-line bg-zebra p-0.5 text-[12.5px] font-semibold">
              <a href={link({ ...period, view: "" })} aria-current={!items ? "true" : undefined} className={`rounded-md px-3 py-1 ${!items ? "bg-white text-ink shadow-sm" : "text-ink-soft"}`}>Bill wise</a>
              <a href={`${link({ ...period, view: "items" })}`} aria-current={items ? "true" : undefined} className={`rounded-md px-3 py-1 ${items ? "bg-white text-ink shadow-sm" : "text-ink-soft"}`}>Item wise</a>
            </div>
            <details className="group mt-2" open={custom}>
              <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[12.5px] font-medium text-brand [&::-webkit-details-marker]:hidden">
                {custom ? "Custom dates" : "Choose dates"}<span className="transition-transform group-open:rotate-180" aria-hidden>▾</span>
              </summary>
              <form className="mt-2 grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                {c.kind === "both" && <input type="hidden" name="as" value={kind} />}
                {items && <input type="hidden" name="view" value="items" />}
                <label className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">From<input type="date" name="from" required defaultValue={from ?? ""} className="mt-1 block h-10 w-full rounded-lg border border-line bg-white px-2 text-[13px] font-normal normal-case tracking-normal text-ink" /></label>
                <label className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">To<input type="date" name="to" defaultValue={to ?? ""} className="mt-1 block h-10 w-full rounded-lg border border-line bg-white px-2 text-[13px] font-normal normal-case tracking-normal text-ink" /></label>
                <button className="h-10 rounded-lg bg-ink px-4 text-[13px] font-semibold text-white">Show</button>
              </form>
            </details>
          </div>
          <div className="hidden text-[12px] text-ink-soft print:block">Period: {periodLabel}</div>

          {/* Summary */}
          <dl className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-4">
            {[
              { k: `Opening${from ? ` · ${dateOnly(from)}` : ""}`, v: fmt(ledger.opening, sym), c: "" },
              { k: customer ? "Billed" : "Bills", v: fmt(debit, sym), c: "" },
              { k: customer ? "Paid" : "Paid to you", v: fmt(credit, sym), c: "text-green-700" },
              { k: "Closing", v: fmt(ledger.closing, sym), c: state === "due" && customer ? "text-amber-700" : "" },
            ].map((x) => (
              <div key={x.k} className="bg-white px-3 py-2.5">
                <dt className="truncate text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft">{x.k}</dt>
                <dd className={`mt-0.5 text-[15px] font-bold tabular-nums ${x.c}`}>{x.v}</dd>
              </div>
            ))}
          </dl>

          <div className="mb-2 mt-5 flex items-baseline justify-between">
            <h2 className="text-[14px] font-bold">Transactions</h2>
            <span className="text-[12px] text-ink-soft">{periodLabel}</span>
          </div>

          {ledger.rows.length === 0 ? (
            <div className="rounded-xl border border-dashed border-line px-4 py-10 text-center">
              <div className="text-[14px] font-semibold">{p === "all" ? "No bills or payments yet" : "No transactions in this period"}</div>
              <p className="mt-1 text-[12.5px] text-ink-soft">
                {p === "all" ? (Math.abs(Number(ledger.opening)) > 0.005 ? "The balance above is the opening balance carried over." : "Your bills and payments will show here.")
                  : <>Try a longer period — <a href={link({ p: "all" })} className="font-medium text-brand">see all time</a>.</>}
              </p>
            </div>
          ) : (<>
            {/* Phone: cards by month */}
            <div className="sm:hidden print:hidden">
              <div className="flex justify-between rounded-lg bg-zebra px-3 py-2 text-[12.5px] font-semibold"><span>Closing balance</span><span className="tabular-nums">{fmt(ledger.closing, sym)}</span></div>
              {groups.map((g) => (
                <section key={g.month} className="mt-3">
                  <h3 className="sticky top-0 z-[1] bg-white/95 py-1 text-[11px] font-semibold uppercase tracking-wider text-ink-soft backdrop-blur">{g.month}</h3>
                  <ul className="divide-y divide-line-soft rounded-xl border border-line">
                    {g.rows.map((r, i) => (
                      <li key={i} id={r === olderStart ? "older-m" : undefined} className="scroll-mt-10 px-3 py-2.5">
                       <div className="flex items-center gap-3">
                        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[15px] font-bold ${isIn(r) ? "bg-green-50 text-green-700" : "bg-amber-50 text-amber-700"}`} aria-hidden>{isIn(r) ? "↓" : "↑"}</span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[13.5px] font-semibold">{title(r)}</div>
                          <div className="truncate text-[11.5px] text-ink-soft">{day(r.at)}{r.method ? ` · ${r.method}` : ""}{r.note && r.kind !== "payment" ? ` · ${r.note}` : ""}</div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className={`text-[14px] font-bold tabular-nums ${isIn(r) ? "text-green-700" : ""}`}>{isIn(r) ? "−" : "+"}{fmt(isIn(r) ? r.credit : r.debit, sym)}</div>
                          <div className="text-[11px] tabular-nums text-ink-soft">Bal {fmt(r.balance, sym)}</div>
                        </div>
                       </div>
                       {!!r.lines?.length && (
                         <ul className="ml-12 mt-1.5 space-y-0.5 border-t border-line-soft pt-1.5 text-[12px]">
                           {r.lines.map((l, j) => (
                             <li key={j} className="flex items-baseline justify-between gap-2">
                               <span className="min-w-0 truncate">{l.name}<span className="text-ink-soft"> · {qtyText(l)} × {fmt(l.rate, sym)}</span></span>
                               <span className="shrink-0 tabular-nums">{fmt(l.amount, sym)}</span>
                             </li>
                           ))}
                         </ul>
                       )}
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              {olderBar("older-m")}
              <div className="mt-3 flex justify-between rounded-lg bg-zebra px-3 py-2 text-[12.5px]"><span className="text-ink-soft">{partial ? "Balance before these entries" : <>Opening balance{from ? ` · ${dateOnly(from)}` : ""}</>}</span><span className="font-semibold tabular-nums">{fmt(before, sym)}</span></div>
            </div>

            {/* Tablet / desktop / print: the classic statement table */}
            <div className="hidden overflow-hidden rounded-xl border border-line sm:block print:block print:rounded-none">
              <table className="w-full text-[13px]">
                <thead><tr className="bg-zebra text-left text-[11px] uppercase tracking-wider text-ink-soft"><th className="px-3 py-2 font-semibold">Date</th><th className="px-3 py-2 font-semibold">Particulars</th>{items && <><th className="px-3 py-2 text-right font-semibold">Qty</th><th className="px-3 py-2 text-right font-semibold">Rate</th><th className="px-3 py-2 text-right font-semibold">Amount</th></>}<th className="px-3 py-2 text-right font-semibold">{customer ? "Billed" : "Bill"}</th><th className="px-3 py-2 text-right font-semibold">{customer ? "Paid" : "Paid to you"}</th><th className="px-3 py-2 text-right font-semibold">Balance</th></tr></thead>
                <tbody className="divide-y divide-line-soft">
                  <tr className="bg-zebra font-semibold"><td className="px-3 py-2" colSpan={items ? 5 : 2}>Closing balance</td><td className="px-3 py-2 text-right tabular-nums">{fmt(debit, sym)}</td><td className="px-3 py-2 text-right tabular-nums text-green-700">{fmt(credit, sym)}</td><td className={`px-3 py-2 text-right tabular-nums ${state === "due" && customer ? "text-amber-700" : ""}`}>{fmt(ledger.closing, sym)}</td></tr>
                  {recent.map((r, i) => (<Fragment key={i}>
                    <tr id={r === olderStart ? "older" : undefined} className="break-inside-avoid">
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums text-ink-soft">{day(r.at)}</td>
                      <td className="px-3 py-2" colSpan={items ? 4 : 1}><span className="font-medium">{title(r)}</span>{r.method ? <span className="text-ink-soft"> · {r.method}</span> : null}{r.note && r.kind !== "payment" ? <span className="text-ink-soft"> — {r.note}</span> : null}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{Number(r.debit) ? fmt(r.debit, sym) : ""}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-green-700">{Number(r.credit) ? fmt(r.credit, sym) : ""}</td>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums">{fmt(r.balance, sym)}</td>
                    </tr>
                    {(r.lines ?? []).map((l, j) => (
                      <tr key={j} className="break-inside-avoid text-[12.5px]">
                        <td />
                        <td className="px-3 py-1 pl-6">{l.name}</td>
                        <td className="whitespace-nowrap px-3 py-1 text-right tabular-nums">{qtyText(l)}</td>
                        <td className="px-3 py-1 text-right tabular-nums">{fmt(l.rate, sym)}</td>
                        <td className="px-3 py-1 text-right tabular-nums">{fmt(l.amount, sym)}</td>
                        <td colSpan={3} />
                      </tr>
                    ))}
                  </Fragment>))}
                  {partial && <tr className="print:hidden"><td className="px-3 py-1" colSpan={items ? 8 : 5}>{olderBar("older")}</td></tr>}
                  <tr className="text-ink-soft"><td className="px-3 py-2" colSpan={items ? 7 : 4}>{partial ? "Balance before these entries" : <>Opening balance{from ? ` (everything before ${dateOnly(from)})` : ""}</>}</td><td className="px-3 py-2 text-right tabular-nums">{fmt(before, sym)}</td></tr>
                </tbody>
              </table>
            </div>
          </>)}

          <ContactShopCard businessName={b?.name ?? ""} shop={shop} waText={waText} countryId={b?.countryId} />

          <div className="mt-4"><StatementToolbar title={`Statement — ${b?.name ?? ""}`} /></div>
          <p className="mt-4 text-center text-[11px] leading-relaxed text-ink-soft">
            System-generated statement from {b?.name}. Generated {stampFmt.format(new Date())}.<br className="hidden sm:inline" /> Questions about an entry? Contact {b?.name}{shop?.mobile ? ` on ${shop.mobile}` : ""}.
          </p>
        </div>
      </article>
    </div>
  );
}

/** The link carries its business (`<id>-…`): render against that business's database (docs/20 §2). */
export default async function PublicStatement(props: { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { token } = await props.params;
  return withBusiness(businessOfPublicToken(token), () => PublicStatementPage(props));
}
