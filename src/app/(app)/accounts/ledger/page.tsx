import Link from "next/link";
import { notFound } from "next/navigation";
import { can, requirePermission } from "@/lib/auth/session";
import { str, type SPRec } from "@/lib/list-params";
import { resolveRange } from "@/lib/reports/range";
import { PageHeader } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { DateFilter, DrCr, PayReceive } from "@/components/accounts/AccountsChrome";
import { describeLedgers, ledgerStatement } from "@/lib/services/gl";
import { groupOf } from "@/lib/accounts/chart";
import { seesAllBranches } from "@/lib/auth/locations";
import { AllBranchesOnly } from "@/components/accounts/AllBranchesOnly";

const DOC_HREF: Record<string, string> = { sale: "/sales/", sale_return: "/sales/", purchase: "/purchases/", purchase_return: "/purchases/", expense: "/expenses/" };

/** Any ledger's statement: opening, entries with running balance (Dr / Cr), closing. */
export default async function LedgerPage({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requirePermission("account.view");
  if (!seesAllBranches(session)) return <AllBranchesOnly title="Ledger" />;
  const sp = await searchParams;
  const key = str(sp, "key"); if (!key) notFound();
  const b = session.business!;
  const fy = resolveRange({}, b.timeZone ?? "Asia/Kolkata", b.fyStartMonth ?? 4, "fy");
  const from = str(sp, "from") || fy.from || null, to = str(sp, "to") || fy.to || null;
  const [info, st] = await Promise.all([describeLedgers(session, [key]), ledgerStatement(session, key, { from, to })]);
  const i = info.get(key.replace(/:[cs]$/, ""));
  const sym = b.currencySymbol;
  return (
    <div>
      <PageHeader title={i?.name ?? key} subtitle={`${groupOf(i?.group ?? "")?.name ?? ""} · ledger statement`} actions={<span className="flex items-center gap-3">{can(session, "payment.create") && <PayReceive k={key} />}<Link href={`/accounts?from=${from ?? ""}&to=${to ?? ""}`} className="text-[12.5px] font-medium text-brand hover:underline">← Chart of accounts</Link></span>} />
      <DateFilter from={from} to={to} extra={<input type="hidden" name="key" value={key} />} />
      <div className="overflow-x-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
        <table className="dt">
          <thead><tr><th>Date</th><th>Voucher</th><th>Particulars</th><th className="num">Debit</th><th className="num">Credit</th><th className="num">Balance</th></tr></thead>
          <tbody>
            <tr className="bg-zebra"><td colSpan={5} className="font-semibold">Opening balance</td><td className="num font-semibold"><DrCr v={st.opening} sym={sym} /></td></tr>
            {st.lines.map((l, k) => {
              const href = l.docType && l.srcId != null && DOC_HREF[l.docType] ? `${DOC_HREF[l.docType]}${l.srcId}` : null;
              return (
                <tr key={k}>
                  <td className="tabular-nums">{l.src === "open" ? "—" : fmtDate(l.at)}</td>
                  <td className="font-mono">{href ? <Link href={href} className="text-brand hover:underline">{l.ref}</Link> : l.ref ?? "—"}</td>
                  <td className="max-w-[420px] text-ink-soft">{l.note}</td>
                  <td className="num">{l.debit ? fmt(l.debit, sym) : ""}</td>
                  <td className="num">{l.credit ? fmt(l.credit, sym) : ""}</td>
                  <td className="num"><DrCr v={l.balance} sym={sym} /></td>
                </tr>
              );
            })}
            {!st.lines.length && <tr><td colSpan={6} className="py-6 text-center text-ink-soft">No entries in this period.</td></tr>}
          </tbody>
          <tfoot><tr className="font-semibold"><td colSpan={3}>Closing balance</td><td className="num">{fmt(st.debit, sym)}</td><td className="num">{fmt(st.credit, sym)}</td><td className="num"><DrCr v={st.closing} sym={sym} /></td></tr></tfoot>
        </table>
      </div>
    </div>
  );
}
