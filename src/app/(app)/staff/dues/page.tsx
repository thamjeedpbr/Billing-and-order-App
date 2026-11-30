import { requirePermission, can } from "@/lib/auth/session";
import { duesPage } from "@/lib/services/deductions";
import { expenseOptions } from "@/lib/services/expenses";
import { today } from "@/lib/services/hrm";
import { LinkButton, PageHeader, Segmented, Toolbar } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { str } from "@/lib/list-params";
import { GovDues } from "@/components/hrm/GovDues";

/** docs/32 §7.6 — Staff & HR › Government dues: what each deduction rule owes per month, paying it, and who it is for. */
export default async function GovernmentDuesPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("hrm.pay_details");
  const sp = await searchParams;
  const show = str(sp, "show", "owed") === "all" ? "all" : "owed";
  const r = await duesPage(session, { owedOnly: show === "owed" });
  const canPay = can(session, "hrm.payroll.pay");
  const opts = canPay ? await expenseOptions(session) : null;
  return (
    <div>
      <PageHeader title="Government dues" desc="PF, ESI, GOSI and other deductions held from salaries, with the business share, until paid"
        actions={<><LinkButton href="/staff/settings/deductions">Deduction rules</LinkButton><LinkButton href="/reports/government-deductions">Report</LinkButton></>} />
      <Toolbar>
        <Segmented value={show} href={(v) => `/staff/dues?show=${v}`} options={[{ value: "owed", label: "Still owed" }, { value: "all", label: "All months" }]} />
      </Toolbar>
      <GovDues rows={r.rows} totals={r.totals} sym={session.business!.currencySymbol} today={today(session)}
        pay={opts && { methods: opts.methods, accounts: opts.accounts, locations: opts.locations, defaultLocationId: opts.defaultLocationId }} />
    </div>
  );
}
