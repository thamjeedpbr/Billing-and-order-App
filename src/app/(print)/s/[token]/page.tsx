import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { getDb, schema as s } from "@/lib/db/client";
import { contactByToken, contactLedger } from "@/lib/services/ledger";
import { fmt } from "@/components/documents/money";
import { fmtDateTime, fmtDate } from "@/lib/format";

/** Public statement (magic link) — modules/contacts.md §Sharing. Read-only, no login; token is a 26-char ULID. */
export const dynamic = "force-dynamic";
export default async function PublicStatement({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const c = await contactByToken(token);
  if (!c) notFound();
  const db = await getDb();
  const b = await db.query.businesses.findFirst({ where: eq(s.businesses.id, c.businessId) });
  const kind = c.kind === "supplier" ? "supplier" : "customer";
  const ledger = await contactLedger(db, c.id, kind);
  const sym = b?.currencySymbol ?? "₹"; const closing = Number(ledger.closing);
  return (
    <div className="mx-auto max-w-3xl px-4">
      <div className="rounded-lg border border-line bg-white p-6 shadow-[var(--shadow)]">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-4">
          <div><div className="text-[18px] font-semibold">{b?.name}</div>{b?.taxNumber1 && <div className="text-[12px] text-ink-soft">{b.taxLabel1 ?? "GSTIN"} {b.taxNumber1}</div>}</div>
          <div className="text-right"><div className="text-[11px] uppercase tracking-wider text-ink-soft">Statement for</div><div className="font-semibold">{c.displayName}</div><div className="text-[12px] text-ink-soft">{c.mobile}</div></div>
        </div>
        <div className="my-4 flex items-end justify-between rounded-md bg-zebra px-4 py-3"><span className="text-[12px] font-semibold uppercase tracking-wider text-ink-soft">{closing > 0 ? (kind === "customer" ? "Balance due" : "Balance payable to you") : closing < 0 ? "Advance on account" : "Settled"}</span><span className={`text-[28px] font-bold tabular-nums ${closing > 0 ? "text-amber-700" : "text-accent"}`}>{fmt(Math.abs(closing), sym)}</span></div>
        <table className="w-full text-[13px]">
          <thead><tr className="border-b border-line text-left text-[11px] uppercase tracking-wider text-ink-soft"><th className="py-1.5">Date</th><th>Particulars</th><th className="text-right">Debit</th><th className="text-right">Credit</th><th className="text-right">Balance</th></tr></thead>
          <tbody>
            <tr className="border-b border-line-soft"><td className="py-1.5" colSpan={4}>Opening balance</td><td className="text-right tabular-nums">{fmt(ledger.opening, sym)}</td></tr>
            {ledger.rows.map((r, i) => <tr key={i} className="border-b border-line-soft"><td className="py-1.5 tabular-nums">{fmtDate(r.at)}</td><td>{({ sale: "Invoice", sale_return: "Credit note", purchase: "Bill", purchase_return: "Debit note", payment: "Payment", refund: "Refund" } as Record<string, string>)[r.kind] ?? r.kind}{r.ref ? ` ${r.ref}` : ""}{r.method ? ` · ${r.method}` : ""}</td><td className="text-right tabular-nums">{r.debit && fmt(r.debit, sym)}</td><td className="text-right tabular-nums text-green-700">{r.credit && fmt(r.credit, sym)}</td><td className="text-right font-semibold tabular-nums">{fmt(r.balance, sym)}</td></tr>)}
          </tbody>
        </table>
        <p className="mt-6 text-center text-[11px] text-ink-soft">Generated {fmtDateTime(new Date())} · This is a system-generated statement from {b?.name}.</p>
      </div>
    </div>
  );
}
