import { requirePermission, can } from "@/lib/auth/session";
import { currentRegister, registerHistory } from "@/lib/services/register";
import { inventoryOptions } from "@/lib/services/inventory";
import { PageHeader } from "@/components/ui";
import { RegisterHistoryTable } from "@/components/tables/RegisterHistoryTable";
import { registerHistoryPage } from "@/lib/services/list-actions";
import { PAGE_SIZE } from "@/lib/list-params";
import { OpenRegisterCard, RegisterSummary } from "@/components/pos/RegisterPanel";

export default async function RegisterPage() {
  const session = await requirePermission("cash_register.view_own");
  const [reg, history, o] = await Promise.all([currentRegister(session), registerHistory(session, { page: 1, pageSize: PAGE_SIZE }), inventoryOptions(session)]);
  const sym = o.sym;
  return (
    <div>
      <PageHeader title="Cash register" subtitle={reg ? "Your register is open" : "No open register"} />
      <div className="mb-4">{reg ? <RegisterSummary reg={reg} sym={sym} canClose={can(session, "cash_register.close")} /> : can(session, "cash_register.open") ? <OpenRegisterCard locations={o.locations} defaultLocationId={o.defaultLocationId} sym={sym} /> : <p className="text-[13px] text-ink-soft">You cannot open a register.</p>}</div>
      <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wider text-ink-soft">History</h2>
      <RegisterHistoryTable initial={history} loadMore={registerHistoryPage} sym={sym} />
    </div>
  );
}
