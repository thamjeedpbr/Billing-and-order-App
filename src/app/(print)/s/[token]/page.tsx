import { notFound } from "next/navigation";
import { and, eq, isNull, isNotNull } from "drizzle-orm";
import { getDb, schema as s } from "@/lib/db/client";
import { contactByToken, contactLedger } from "@/lib/services/ledger";
import { fmt } from "@/components/documents/money";
import { fmtDateTime, fmtDate } from "@/lib/format";

/**
 * Public statement (magic link) — modules/contacts.md §Sharing. Read-only, no login; the token is a 26-char ULID that
 * the business can rotate. Period presets fold everything earlier into the opening balance; the closing balance is
 * always the full balance. "Pay via UPI" appears when the business has a UPI id on a payment account.
 */
export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };
const LABEL: Record<string, string> = { sale: "Invoice", sale_return: "Credit note", purchase: "Bill", purchase_return: "Debit note", payment: "Payment", refund: "Refund" };

export default async function PublicStatement({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { token } = await params; const sp = await searchParams;
  if (!/^[0-9a-z]{20,32}$/i.test(token)) notFound();
  const c = await contactByToken(token);
  if (!c || !c.isActive) notFound();
  const db = await getDb();
  const [b, loc, upi] = await Promise.all([
    db.query.businesses.findFirst({ where: eq(s.businesses.id, c.businessId) }),
    // the business has no phone of its own: the main location's number is the one customers call
    db.select({ mobile: s.locations.mobile }).from(s.locations).where(and(eq(s.locations.businessId, c.businessId), isNull(s.locations.deletedAt), isNotNull(s.locations.mobile))).orderBy(s.locations.id).limit(1).then((r) => r[0]?.mobile ?? null),
    db.select({ upiId: s.paymentAccounts.upiId, name: s.paymentAccounts.name }).from(s.paymentAccounts).where(and(eq(s.paymentAccounts.businessId, c.businessId), isNull(s.paymentAccounts.deletedAt), eq(s.paymentAccounts.isClosed, false), isNotNull(s.paymentAccounts.upiId))).limit(1),
  ]);
  const kind = (typeof sp.as === "string" && sp.as === "supplier") || c.kind === "supplier" ? "supplier" : "customer";
  // period: ?p=3m (default) | 6m | fy | all, or explicit from/to
  const p = typeof sp.p === "string" ? sp.p : "3m";
  const today = new Date(); const iso = (d: Date) => d.toISOString().slice(0, 10);
  const fyStart = new Date(today.getMonth() + 1 >= (b?.fyStartMonth ?? 4) ? today.getFullYear() : today.getFullYear() - 1, (b?.fyStartMonth ?? 4) - 1, 1);
  const from = typeof sp.from === "string" && sp.from ? sp.from : p === "6m" ? iso(new Date(today.getFullYear(), today.getMonth() - 6, 1)) : p === "fy" ? iso(fyStart) : p === "all" ? undefined : iso(new Date(today.getFullYear(), today.getMonth() - 3, 1));
  const to = typeof sp.to === "string" && sp.to ? sp.to : undefined;
  const ledger = await contactLedger(db, c.id, kind, { from, to });
  const sym = b?.currencySymbol ?? "₹"; const closing = Number(ledger.closing);
  const debit = ledger.rows.reduce((a, r) => a + Number(r.debit || 0), 0), credit = ledger.rows.reduce((a, r) => a + Number(r.credit || 0), 0);
  const link = (q: Record<string, string>) => `/s/${token}?${new URLSearchParams({ ...(c.kind === "both" ? { as: kind } : {}), ...q }).toString()}`;
  const upiUrl = kind === "customer" && closing > 0.005 && upi[0]?.upiId ? `upi://pay?${new URLSearchParams({ pa: upi[0].upiId, pn: b?.name ?? "", am: closing.toFixed(2), cu: b?.currencyCode ?? "INR", tn: `Payment to ${b?.name ?? ""} - ${c.displayName}` }).toString()}` : null;

  return (
    <div className="mx-auto max-w-3xl px-4">
      <div className="rounded-lg border border-line bg-white p-6 shadow-[var(--shadow)]">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-4">
          <div><div className="text-[18px] font-semibold">{b?.name}</div>{b?.taxNumber1 && <div className="text-[12px] text-ink-soft">{b.taxLabel1 ?? "GSTIN"} {b.taxNumber1}</div>}{loc && <div className="text-[12px] text-ink-soft">{loc}</div>}</div>
          <div className="text-right"><div className="text-[11px] uppercase tracking-wider text-ink-soft">Statement for</div><div className="font-semibold">{c.displayName}</div><div className="text-[12px] text-ink-soft">{c.mobile}</div></div>
        </div>

        <div className="my-4 flex flex-wrap items-center gap-1.5 text-[12px] print:hidden">
          <span className="text-ink-soft">Period:</span>
          {[["3m", "Last 3 months"], ["6m", "Last 6 months"], ["fy", "This financial year"], ["all", "All time"]].map(([k, l]) => <a key={k} href={link({ p: k! })} className={`rounded-full border px-2.5 py-0.5 ${p === k && !(typeof sp.from === "string" && sp.from) ? "border-brand bg-brand text-white" : "border-line hover:bg-zebra"}`}>{l}</a>)}
          <form className="ml-auto flex items-center gap-1"><input type="hidden" name="p" value="custom" />{c.kind === "both" && <input type="hidden" name="as" value={kind} />}<input type="date" name="from" defaultValue={from ?? ""} className="h-7 rounded border border-line px-1.5 text-[12px]" /><span>–</span><input type="date" name="to" defaultValue={to ?? ""} className="h-7 rounded border border-line px-1.5 text-[12px]" /><button className="h-7 rounded border border-line px-2 hover:bg-zebra">Go</button></form>
          {c.kind === "both" && <a href={link({ p, as: kind === "customer" ? "supplier" : "customer" })} className="rounded-full border border-line px-2.5 py-0.5 hover:bg-zebra">View as {kind === "customer" ? "supplier" : "customer"}</a>}
        </div>

        <div className="my-4 grid gap-2 sm:grid-cols-4">
          <div className="rounded-md bg-zebra px-3 py-2"><div className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft">Opening ({from ? fmtDate(from as string) : "start"})</div><div className="text-[16px] font-semibold tabular-nums">{fmt(ledger.opening, sym)}</div></div>
          <div className="rounded-md bg-zebra px-3 py-2"><div className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft">{kind === "customer" ? "Billed" : "Bills"}</div><div className="text-[16px] font-semibold tabular-nums">{fmt(debit, sym)}</div></div>
          <div className="rounded-md bg-zebra px-3 py-2"><div className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft">{kind === "customer" ? "Paid / credited" : "Paid to you"}</div><div className="text-[16px] font-semibold tabular-nums text-green-700">{fmt(credit, sym)}</div></div>
          <div className={`rounded-md px-3 py-2 ${closing > 0.005 ? "bg-amber-50" : "bg-green-50"}`}><div className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft">{closing > 0.005 ? (kind === "customer" ? "Balance due" : "Balance payable to you") : closing < -0.005 ? (kind === "customer" ? "Advance on account" : "You owe") : "Settled"}</div><div className={`text-[20px] font-bold tabular-nums ${closing > 0.005 ? "text-amber-700" : "text-green-700"}`}>{fmt(Math.abs(closing), sym)}</div></div>
        </div>
        {upiUrl && <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-brand/30 bg-sel/40 px-3 py-2 text-[12.5px] print:hidden"><span>Pay <b>{fmt(closing, sym)}</b> to {b?.name} by UPI ({upi[0]!.upiId}).</span><a href={upiUrl} className="rounded-md bg-brand px-3 py-1.5 font-semibold text-white">Pay via UPI app</a></div>}

        <table className="w-full text-[13px]">
          <thead><tr className="border-b border-line text-left text-[11px] uppercase tracking-wider text-ink-soft"><th className="py-1.5">Date</th><th>Particulars</th><th className="text-right">{kind === "customer" ? "Billed" : "Bill"}</th><th className="text-right">{kind === "customer" ? "Paid" : "Paid to you"}</th><th className="text-right">Balance</th></tr></thead>
          <tbody>
            <tr className="border-b border-line-soft"><td className="py-1.5" colSpan={4}>Opening balance{from ? ` (everything before ${fmtDate(from as string)})` : ""}</td><td className="text-right tabular-nums">{fmt(ledger.opening, sym)}</td></tr>
            {ledger.rows.map((r, i) => <tr key={i} className="border-b border-line-soft"><td className="py-1.5 tabular-nums">{fmtDate(r.at)}</td><td>{LABEL[r.kind] ?? r.kind}{r.ref ? ` ${r.ref}` : ""}{r.method ? ` · ${r.method}` : ""}{r.note && r.kind !== "payment" ? <span className="text-ink-soft"> — {r.note}</span> : null}</td><td className="text-right tabular-nums">{r.debit && fmt(r.debit, sym)}</td><td className="text-right tabular-nums text-green-700">{r.credit && fmt(r.credit, sym)}</td><td className="text-right font-semibold tabular-nums">{fmt(r.balance, sym)}</td></tr>)}
            {ledger.rows.length === 0 && <tr><td colSpan={5} className="py-6 text-center text-ink-soft">No transactions in this period.</td></tr>}
            <tr className="border-t border-line font-semibold"><td className="py-1.5" colSpan={2}>Closing balance</td><td className="text-right tabular-nums">{fmt(debit, sym)}</td><td className="text-right tabular-nums text-green-700">{fmt(credit, sym)}</td><td className={`text-right tabular-nums ${closing > 0.005 ? "text-amber-700" : ""}`}>{fmt(ledger.closing, sym)}</td></tr>
          </tbody>
        </table>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-soft print:hidden">
          <button className="rounded border border-line px-2 py-1 hover:bg-zebra" data-print>Print / save as PDF</button>
          {loc && <a href={`https://wa.me/${loc.replace(/\D/g, "").replace(/^0+/, "").replace(/^(\d{10})$/, "91$1")}?text=${encodeURIComponent(`Hello ${b?.name ?? ""}, regarding my statement (${c.displayName})`)}`} className="rounded border border-line px-2 py-1 hover:bg-zebra">Message {b?.name} on WhatsApp</a>}
        </div>
        <p className="mt-4 text-center text-[11px] text-ink-soft">Generated {fmtDateTime(new Date())} · This is a system-generated statement from {b?.name}. Balances are live as of the moment this page opened.</p>
      </div>
      <script dangerouslySetInnerHTML={{ __html: `document.querySelector('[data-print]')?.addEventListener('click',()=>window.print())` }} />
    </div>
  );
}
