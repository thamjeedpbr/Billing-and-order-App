import { requirePermission } from "@/lib/auth/session";
import { commissionStaff, listRules } from "@/lib/services/commissions";
import { Badge, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { NewRuleButton, StopRuleButton } from "@/components/commissions/CommissionsUI";
import { COMMISSION_BASIS_LABEL, COMMISSION_MODULE_GATE, COMMISSION_MODULE_LABEL, COMMISSION_MODULES, type CommissionBasis, type CommissionModule } from "@/lib/commission-rules";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";

/** Commission rules (modules/commissions.md §Rules): one active rule per person per module; old rules stay for history. */
export default async function CommissionRulesPage() {
  const session = await requirePermission("commissions.rules.manage");
  const [rules, staff] = await Promise.all([listRules(session), commissionStaff(session)]);
  const sym = session.business!.currencySymbol;
  const modules = COMMISSION_MODULES.filter((m) => { const g = COMMISSION_MODULE_GATE[m]; return !g || !!session.business!.enabledModules?.[g]; });
  const active = rules.filter((r) => r.isActive), old = rules.filter((r) => !r.isActive);
  const rate = (r: (typeof rules)[number]) => (r.rateType === "fixed" ? `${fmt(r.rate, sym)} per bill` : `${Number(r.rate)}%`);
  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Commission rules" subtitle="Who earns, on what, at what rate" actions={<><LinkButton href="/commissions">Back</LinkButton><NewRuleButton staff={staff.map((u) => ({ id: u.id, name: u.name }))} modules={modules} sym={sym} /></>} />
      {active.length === 0 ? <EmptyState title="No rules yet" hint="Add a rule: a technician on repair labour, a sales person on their bills…" /> : (
        <div className="overflow-x-auto rounded-[10px] border border-line bg-white">
          <table className="dt">
            <thead><tr><th>Staff</th><th>Earns on</th><th>Worked out on</th><th className="num">Rate</th><th>Since</th><th /></tr></thead>
            <tbody>{active.map((r) => (
              <tr key={r.id}>
                <td className="font-semibold">{r.name}</td>
                <td>{COMMISSION_MODULE_LABEL[r.module as CommissionModule] ?? r.module}</td>
                <td>{COMMISSION_BASIS_LABEL[r.basis as CommissionBasis] ?? r.basis}</td>
                <td className="num font-semibold">{rate(r)}</td>
                <td className="text-ink-soft">{fmtDateTime(r.createdAt)}</td>
                <td className="text-right"><StopRuleButton id={r.id} /></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {old.length > 0 && (
        <details className="gbox p-3">
          <summary className="cursor-pointer text-[13px] font-semibold">Earlier rules ({old.length})</summary>
          <table className="dt mt-2">
            <thead><tr><th>Staff</th><th>Earns on</th><th>Worked out on</th><th className="num">Rate</th><th>From</th><th>To</th></tr></thead>
            <tbody>{old.map((r) => (
              <tr key={r.id}><td>{r.name}</td><td>{COMMISSION_MODULE_LABEL[r.module as CommissionModule] ?? r.module}</td><td>{COMMISSION_BASIS_LABEL[r.basis as CommissionBasis] ?? r.basis}</td><td className="num">{rate(r)}</td>
                <td className="text-ink-soft">{fmtDateTime(r.createdAt)}</td><td className="text-ink-soft">{r.deactivatedAt ? fmtDateTime(r.deactivatedAt) : "—"}</td></tr>
            ))}</tbody>
          </table>
        </details>
      )}
      <p className="text-[12.5px] text-ink-soft"><Badge tone="neutral">How it works</Badge> Sales earn for the person who billed; a repair earns for its technician when it is delivered; a rental earns for the person who made it. Amounts are before tax. A return or a cancelled bill takes the commission back. Changing a rule never changes what was already earned.</p>
    </div>
  );
}
