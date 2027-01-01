import { ForbiddenError } from "@/lib/auth/session";
import { pageSession } from "@/lib/auth/page-session";
import { allBranchesDay, dayPage } from "@/lib/services/money-days";
import { Checks, Lines } from "@/components/money/DailyMoney";
import { AllBranchesMoney } from "@/components/money/AllBranchesMoney";
import { fmt } from "@/components/documents/money";
import { DAY_STATUS } from "@/lib/payments/money-day";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { str, type SPRec } from "@/lib/list-params";
import { AutoPrint } from "../reports/[slug]/print";

/** The Daily money report on paper: one branch, or every branch (`?branch=all`). */
export default async function Page({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await pageSession("account.day_view");
  const sp = await searchParams, date = str(sp, "date"), every = str(sp, "branch") === "all";
  const all = every ? await allBranchesDay(session, date) : null, p = every ? null : await dayPage(session, { branch: Number(str(sp, "branch")) || null, date });
  if (!all && !p) throw new ForbiddenError("account.day_view");
  const d = p?.state ?? null;
  return (
    <div className="mx-auto max-w-[1100px] bg-white p-6 text-[12px] text-black print:max-w-none print:p-0">
      <style>{`@media print { @page { size: A4 landscape; margin: 10mm; } body { background: #fff; } .no-print { display: none } section { break-inside: avoid } }`}</style>
      <div className="mb-3 flex items-end justify-between border-b border-black pb-2">
        <div><div className="text-[16px] font-bold">{session.business!.name}</div><div className="text-[13px] font-semibold">Daily money report, {all ? "all branches" : p!.branch}</div></div>
        <div className="text-right text-[11px]"><div>{fmtDate(all?.day ?? p!.day)}{p && `, ${d ? DAY_STATUS[d.status] : "Not started"}`}</div>
          {d && <div>{[`Started by ${d.openedBy}`, d.closedAt && `closed by ${d.closedBy}`, d.verifiedAt && `verified by ${d.verifiedBy}`].filter(Boolean).join(", ")}</div>}<div>Printed {fmtDateTime(new Date())}</div></div>
      </div>
      {all && <AllBranchesMoney {...all} plain />}
      {p && <div className="grid gap-4">
        <Lines title={`${p.branch} accounts`} lines={p.own} empty="None of its own" sym={p.sym} branchId={p.branchId} day={p.day} plain />
        <Lines title="Master accounts, this branch only" lines={p.shared} master empty="Nothing on this day" sym={p.sym} branchId={p.branchId} day={p.day} plain />
        {p.transfers.length > 0 && <section className="rounded-[10px] border border-line"><h2 className="border-b border-line-soft px-4 py-2 text-[13px] font-semibold">Transfers, adjustments and profit sharing</h2>
          <table className="dt w-full"><tbody>{p.transfers.filter((t) => t.state !== "cancelled").map((t) => <tr key={t.id}><td>{t.docNo}</td><td>{t.line}{t.state === "waiting" ? " (not confirmed yet)" : ""}</td><td className="num">{t.sign === "-" ? "−" : ""}{fmt(t.amount, p.sym)}</td></tr>)}</tbody></table></section>}
        {d && d.status !== "open" && <section className="rounded-[10px] border border-line"><h2 className="border-b border-line-soft px-4 py-2 text-[13px] font-semibold">Daily check</h2><Checks checks={d.checks} note={d.note} sym={p.sym} /></section>}
      </div>}
      <AutoPrint />
    </div>);
}
