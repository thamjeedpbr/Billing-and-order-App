import { notFound } from "next/navigation";
import { and, desc, eq, isNull, isNotNull, sql } from "drizzle-orm";
import { getDb, schema as s } from "@/lib/db/client";
import { contactByToken, contactLedger, type LedgerRow } from "@/lib/services/ledger";
import { fmt } from "@/components/documents/money";
import { CopyUpi, StatementToolbar } from "@/components/contacts/PublicStatementActions";

/**
 * Public statement (magic link) — modules/contacts.md §Sharing. Read-only, no login; the token is a 26-char ULID that
 * the business can rotate. Period presets fold everything earlier into the opening balance; the closing balance is
 * always the full balance. "Pay via UPI" appears when the business has a UPI id on a payment account.
 * Phone first: most people open this from a WhatsApp message — balance and Pay up top, transactions as cards.
 */
export const dynamic = "force-dynamic";
export const metadata = { title: "Account statement", robots: { index: false, follow: false } };

const LABEL: Record<string, string> = { sale: "Invoice", sale_return: "Credit note", purchase: "Bill", purchase_return: "Debit note", payment: "Payment", refund: "Refund" };
const PERIODS = [["3m", "3 months"], ["6m", "6 months"], ["fy", "This FY"], ["all", "All time"]] as const;
const waNumber = (m: string) => m.replace(/\D/g, "").replace(/^0+/, "").replace(/^(\d{10})$/, "91$1");

export default async function PublicStatement({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { token } = await params; const sp = await searchParams;
  if (!/^[0-9a-z]{20,32}$/i.test(token)) notFound();
  const c = await contactByToken(token);
  if (!c || !c.isActive) notFound();
  const db = await getDb();
  const SHOP = { name: s.locations.name, mobile: s.locations.mobile, email: s.locations.email, website: s.locations.website, line1: s.locations.addressLine1, line2: s.locations.addressLine2, city: s.locations.city, state: s.locations.state, zip: s.locations.zipCode };
  const [b, shop, upi] = await Promise.all([
    db.query.businesses.findFirst({ where: eq(s.businesses.id, c.businessId) }),
    // The shop they deal with: where their latest bill was made; else the main location. The business itself has no
    // phone — a location's number is the one people call.
    db.select(SHOP).from(s.documents).innerJoin(s.locations, eq(s.locations.id, s.documents.locationId))
      .where(and(eq(s.documents.businessId, c.businessId), eq(s.documents.contactId, c.id), isNull(s.locations.deletedAt), isNotNull(s.locations.mobile)))
      .orderBy(desc(s.documents.docDate)).limit(1)
      .then(async (r) => r[0] ?? (await db.select(SHOP).from(s.locations).where(and(eq(s.locations.businessId, c.businessId), isNull(s.locations.deletedAt))).orderBy(sql`${s.locations.mobile} is null`, s.locations.id).limit(1))[0] ?? null),
    db.select({ upiId: s.paymentAccounts.upiId, name: s.paymentAccounts.name }).from(s.paymentAccounts).where(and(eq(s.paymentAccounts.businessId, c.businessId), isNull(s.paymentAccounts.deletedAt), eq(s.paymentAccounts.isClosed, false), isNotNull(s.paymentAccounts.upiId))).limit(1),
  ]);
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

  const ledger = await contactLedger(db, c.id, kind, { from, to });
  const sym = b?.currencySymbol ?? "₹"; const closing = Number(ledger.closing);
  const debit = ledger.rows.reduce((a, r) => a + Number(r.debit || 0), 0), credit = ledger.rows.reduce((a, r) => a + Number(r.credit || 0), 0);
  const link = (q: Record<string, string>) => `/s/${token}?${new URLSearchParams({ ...(c.kind === "both" ? { as: kind } : {}), ...q }).toString()}`;
  const upiId = upi[0]?.upiId ?? null;
  const upiUrl = customer && closing > 0.005 && upiId ? `upi://pay?${new URLSearchParams({ pa: upiId, pn: b?.name ?? "", am: closing.toFixed(2), cu: b?.currencyCode ?? "INR", tn: `Payment to ${b?.name ?? ""} - ${c.displayName}` }).toString()}` : null;

  // Balance wording, from the reader's side: a customer owes / has an advance; a supplier is owed / owes back.
  const state = closing > 0.005 ? "due" : closing < -0.005 ? "credit" : "settled";
  const headline = state === "settled" ? "All settled" : customer ? (state === "due" ? "Balance due" : "Advance with us") : state === "due" ? "We owe you" : "You owe us";
  const tone = state === "settled" ? "green" : customer ? (state === "due" ? "amber" : "green") : state === "due" ? "blue" : "amber";
  const HERO = { amber: "from-[#b45309] to-[#92400e]", green: "from-[#15803d] to-[#166534]", blue: "from-[#1f45d1] to-[#1e3a8a]" }[tone];
  const periodLabel = from ? `${dateOnly(from)} – ${to ? dateOnly(to) : "today"}` : "All time";
  const loc = shop?.mobile ?? null;
  const address = shop ? [shop.line1, shop.line2, [shop.city, shop.state].filter(Boolean).join(", "), shop.zip].filter(Boolean).join(", ") : "";
  const mapsUrl = address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${b?.name ?? ""} ${address}`)}` : null;
  const waHref = loc ? `https://wa.me/${waNumber(loc)}?text=${encodeURIComponent(`Hello ${b?.name ?? ""}, this is ${c.displayName} — about my statement`)}` : null;
  const initials = (b?.name ?? "?").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();

  // Newest first, like a bank app. The ledger is built oldest-first (running balance), so each row's balance is still
  // the balance right after that entry; the closing balance sits on top and the opening balance at the bottom.
  const recent = [...ledger.rows].reverse();
  // Transactions grouped by month for the phone list.
  const groups: Array<{ month: string; rows: LedgerRow[] }> = [];
  for (const r of recent) { const m = monthFmt.format(new Date(r.at)); const g = groups.at(-1); if (g && g.month === m) g.rows.push(r); else groups.push({ month: m, rows: [r] }); }
  const title = (r: LedgerRow) => `${LABEL[r.kind] ?? r.kind}${r.ref ? ` ${r.ref}` : ""}`;
  const isIn = (r: LedgerRow) => Number(r.credit || 0) > 0; // money received / credited reduces what is owed

  return (
    <div className="mx-auto max-w-3xl sm:px-4 print:max-w-none print:px-0">
      <article className="-mt-4 overflow-hidden bg-white shadow-[var(--shadow)] sm:mt-0 sm:rounded-2xl sm:border sm:border-line print:rounded-none print:border-0 print:shadow-none">
        {/* Business */}
        <header className="flex items-center gap-3 border-b border-line-soft px-4 py-4 sm:px-6">
          {b?.logoUrl
            // eslint-disable-next-line @next/next/no-img-element -- tenant-uploaded logo on an arbitrary host
            ? <img src={b.logoUrl} alt="" className="h-11 w-11 shrink-0 rounded-xl border border-line-soft object-contain" />
            : <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand text-[15px] font-bold text-white print:hidden">{initials}</div>}
          <div className="min-w-0 flex-1">
            <div className="truncate text-[16px] font-bold leading-tight sm:text-[18px]">{b?.name}</div>
            <div className="mt-0.5 flex flex-wrap gap-x-3 text-[12px] text-ink-soft">
              {b?.taxNumber1 && <span>{b.taxLabel1 ?? "GSTIN"} {b.taxNumber1}</span>}
              {loc && <span className="tabular-nums">{loc}</span>}
            </div>
          </div>
          {loc && (
            <div className="flex shrink-0 gap-1.5 print:hidden">
              <a href={`tel:${loc.replace(/[^\d+]/g, "")}`} aria-label={`Call ${b?.name}`} className="flex h-10 w-10 items-center justify-center rounded-full border border-line text-ink-soft hover:bg-zebra">
                <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" /></svg>
              </a>
              <a href={waHref!} aria-label={`Message ${b?.name} on WhatsApp`} className="flex h-10 w-10 items-center justify-center rounded-full bg-[#25d366] text-white hover:brightness-95">
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor" aria-hidden><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2m0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2m4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.4-2.9c-.3-.4.3-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.9c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6a2.7 2.7 0 0 0 1.8-1.2 2.2 2.2 0 0 0 .1-1.2c0-.1-.2-.2-.5-.3" /></svg>
              </a>
            </div>
          )}
        </header>

        {/* Balance */}
        <section className={`bg-gradient-to-br ${HERO} px-4 pb-5 pt-4 text-white sm:px-6 print:bg-none print:text-ink`}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11px] font-semibold uppercase tracking-[.12em] text-white/75 print:text-ink-soft">Statement for</div>
              <div className="truncate text-[15px] font-semibold">{c.displayName}</div>
              {c.mobile && <div className="text-[12px] tabular-nums text-white/75 print:text-ink-soft">{c.mobile}</div>}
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
            <details className="group mt-2" open={custom}>
              <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[12.5px] font-medium text-brand [&::-webkit-details-marker]:hidden">
                {custom ? "Custom dates" : "Choose dates"}<span className="transition-transform group-open:rotate-180" aria-hidden>▾</span>
              </summary>
              <form className="mt-2 grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                {c.kind === "both" && <input type="hidden" name="as" value={kind} />}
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
                      <li key={i} className="flex items-center gap-3 px-3 py-2.5">
                        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[15px] font-bold ${isIn(r) ? "bg-green-50 text-green-700" : "bg-amber-50 text-amber-700"}`} aria-hidden>{isIn(r) ? "↓" : "↑"}</span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[13.5px] font-semibold">{title(r)}</div>
                          <div className="truncate text-[11.5px] text-ink-soft">{day(r.at)}{r.method ? ` · ${r.method}` : ""}{r.note && r.kind !== "payment" ? ` · ${r.note}` : ""}</div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className={`text-[14px] font-bold tabular-nums ${isIn(r) ? "text-green-700" : ""}`}>{isIn(r) ? "−" : "+"}{fmt(isIn(r) ? r.credit : r.debit, sym)}</div>
                          <div className="text-[11px] tabular-nums text-ink-soft">Bal {fmt(r.balance, sym)}</div>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              <div className="mt-3 flex justify-between rounded-lg bg-zebra px-3 py-2 text-[12.5px]"><span className="text-ink-soft">Opening balance{from ? ` · ${dateOnly(from)}` : ""}</span><span className="font-semibold tabular-nums">{fmt(ledger.opening, sym)}</span></div>
            </div>

            {/* Tablet / desktop / print: the classic statement table */}
            <div className="hidden overflow-hidden rounded-xl border border-line sm:block print:block print:rounded-none">
              <table className="w-full text-[13px]">
                <thead><tr className="bg-zebra text-left text-[11px] uppercase tracking-wider text-ink-soft"><th className="px-3 py-2 font-semibold">Date</th><th className="px-3 py-2 font-semibold">Particulars</th><th className="px-3 py-2 text-right font-semibold">{customer ? "Billed" : "Bill"}</th><th className="px-3 py-2 text-right font-semibold">{customer ? "Paid" : "Paid to you"}</th><th className="px-3 py-2 text-right font-semibold">Balance</th></tr></thead>
                <tbody className="divide-y divide-line-soft">
                  <tr className="bg-zebra font-semibold"><td className="px-3 py-2" colSpan={2}>Closing balance</td><td className="px-3 py-2 text-right tabular-nums">{fmt(debit, sym)}</td><td className="px-3 py-2 text-right tabular-nums text-green-700">{fmt(credit, sym)}</td><td className={`px-3 py-2 text-right tabular-nums ${state === "due" && customer ? "text-amber-700" : ""}`}>{fmt(ledger.closing, sym)}</td></tr>
                  {recent.map((r, i) => (
                    <tr key={i} className="break-inside-avoid">
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums text-ink-soft">{day(r.at)}</td>
                      <td className="px-3 py-2"><span className="font-medium">{title(r)}</span>{r.method ? <span className="text-ink-soft"> · {r.method}</span> : null}{r.note && r.kind !== "payment" ? <span className="text-ink-soft"> — {r.note}</span> : null}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{Number(r.debit) ? fmt(r.debit, sym) : ""}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-green-700">{Number(r.credit) ? fmt(r.credit, sym) : ""}</td>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums">{fmt(r.balance, sym)}</td>
                    </tr>
                  ))}
                  <tr className="text-ink-soft"><td className="px-3 py-2" colSpan={4}>Opening balance{from ? ` (everything before ${dateOnly(from)})` : ""}</td><td className="px-3 py-2 text-right tabular-nums">{fmt(ledger.opening, sym)}</td></tr>
                </tbody>
              </table>
            </div>
          </>)}

          {shop && (loc || address || shop.email) && (
            <section className="mt-5 rounded-xl border border-line bg-zebra/60 p-4 print:border-0 print:bg-transparent print:p-0">
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Contact the shop</h2>
              <div className="mt-1 text-[15px] font-bold">{b?.name}{shop.name && shop.name !== b?.name ? <span className="font-medium text-ink-soft"> · {shop.name}</span> : null}</div>
              {loc && <a href={`tel:${loc.replace(/[^\d+]/g, "")}`} className="mt-0.5 block text-[18px] font-semibold tabular-nums text-brand">{loc}</a>}
              {address && <p className="mt-1 text-[12.5px] leading-snug text-ink-soft">{address}</p>}
              {(shop.email || shop.website) && (
                <p className="mt-1 flex flex-wrap gap-x-3 text-[12.5px]">
                  {shop.email && <a href={`mailto:${shop.email}`} className="text-brand hover:underline">{shop.email}</a>}
                  {shop.website && <a href={shop.website.startsWith("http") ? shop.website : `https://${shop.website}`} target="_blank" rel="noopener noreferrer" className="text-brand hover:underline">{shop.website.replace(/^https?:\/\//, "")}</a>}
                </p>
              )}
              {(loc || mapsUrl) && (
                <div className="mt-3 grid grid-cols-2 gap-2 sm:flex print:hidden">
                  {loc && (
                    <a href={`tel:${loc.replace(/[^\d+]/g, "")}`} className="flex h-11 items-center justify-center gap-2 rounded-xl bg-brand px-5 text-[14px] font-bold text-white hover:bg-brand-2">
                      <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" /></svg>
                      Call
                    </a>
                  )}
                  {waHref && (
                    <a href={waHref} className="flex h-11 items-center justify-center gap-2 rounded-xl bg-[#25d366] px-5 text-[14px] font-bold text-white hover:brightness-95">
                      <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="currentColor" aria-hidden><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2m0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2" /></svg>
                      WhatsApp
                    </a>
                  )}
                  {mapsUrl && (
                    <a href={mapsUrl} target="_blank" rel="noopener noreferrer" className={`flex h-11 items-center justify-center gap-2 rounded-xl border border-line bg-white px-5 text-[14px] font-semibold text-ink hover:bg-zebra col-span-2 sm:col-span-1`}>
                      <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden><path d="M12 21s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z" /><circle cx="12" cy="9" r="2.5" /></svg>
                      Directions
                    </a>
                  )}
                </div>
              )}
            </section>
          )}

          <div className="mt-4"><StatementToolbar title={`Statement — ${b?.name ?? ""}`} /></div>
          <p className="mt-4 text-center text-[11px] leading-relaxed text-ink-soft">
            System-generated statement from {b?.name}. Generated {stampFmt.format(new Date())}.<br className="hidden sm:inline" /> Questions about an entry? Contact {b?.name}{loc ? ` on ${loc}` : ""}.
          </p>
        </div>
      </article>
    </div>
  );
}
