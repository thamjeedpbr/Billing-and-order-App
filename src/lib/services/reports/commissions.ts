import "server-only";
import type { ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import type { Session } from "@/lib/auth/session";
import { commissionStaff, commissionSummary, listCommissionEntries } from "@/lib/services/commissions";
import { COMMISSION_BASIS_LABEL, COMMISSION_MODULE_LABEL, type CommissionBasis, type CommissionModule } from "@/lib/commission-rules";

/**
 * Staff commission report (modules/commissions.md §Screens / reports): per person earned, reversed, paid out and
 * pending; or every ledger line with the bill it came from. Without `commissions.view_all` it shows only the viewer.
 * Dated on the entry date (billing / delivery day; returns and cancels on the day they happened).
 */
const MAX = 2000;

async function run(session: Session, f: ReportFilters): Promise<ReportResult> {
  const q = { from: f.from || undefined, to: f.to || undefined, userId: Number(f.params.user) || null };
  if (f.view === "entries") {
    const r = await listCommissionEntries(session, { ...q, page: 1, pageSize: MAX });
    const rows: Row[] = r.rows.map((e) => ({
      date: e.entryDate, staff: e.name, bill: e.docNo ?? (e.sourceId == null ? "—" : `#${e.sourceId}`), _href: e.jobId ? `/repairs/${e.jobId}` : e.rentalId ? `/rentals/${e.rentalId}` : e.sourceId == null ? null : `/sales/${e.sourceId}`,
      module: COMMISSION_MODULE_LABEL[e.module as CommissionModule] ?? e.module, basis: COMMISSION_BASIS_LABEL[e.basis as CommissionBasis] ?? e.basis,
      rate: e.rateType === "fixed" ? `${Number(e.rate).toFixed(2)} per bill` : `${Number(e.rate)}%`, base: e.baseAmount, amount: e.amount, note: e.note ?? "",
    }));
    return {
      columns: [{ key: "date", label: "Date", kind: "date" }, { key: "staff", label: "Staff" }, { key: "bill", label: "Bill", href: "_href" }, { key: "module", label: "Module" }, { key: "basis", label: "Basis" },
        { key: "rate", label: "Rate", noTotal: true }, { key: "base", label: "On", kind: "money", noTotal: true }, { key: "amount", label: "Commission", kind: "money" }, { key: "note", label: "Note" }],
      rows, truncated: r.total > MAX,
    };
  }
  const s = await commissionSummary(session, q);
  return {
    columns: [{ key: "staff", label: "Staff", href: "_href" }, { key: "entries", label: "Entries", kind: "int" }, { key: "earned", label: "Earned", kind: "money" }, { key: "reversed", label: "Reversed", kind: "money" },
      { key: "net", label: "Net", kind: "money" }, { key: "paid", label: "Paid out", kind: "money" }, { key: "pending", label: "Pending now", kind: "money" }],
    rows: s.rows.map((r) => ({ staff: r.name, _href: `/commissions/entries?user=${r.userId}${f.from ? `&from=${f.from}` : ""}${f.to ? `&to=${f.to}` : ""}`, entries: r.entries, earned: r.earned, reversed: r.reversed, net: r.net, paid: r.paid, pending: r.pending })),
    kpis: [
      { label: "Earned", value: s.totals.earned }, { label: "Reversed", value: s.totals.reversed, tone: Number(s.totals.reversed) > 0 ? "red" : "neutral" },
      { label: "Paid out", value: s.totals.paid }, { label: "Pending now", value: s.totals.pending, tone: "blue" },
    ],
    note: "Earned / reversed / paid out are in the period; pending now = everything earned − everything paid out, whatever the period. Commission is worked out before tax; a return or a cancelled bill writes a reversal on the day it happens.",
  };
}

export const COMMISSION_REPORTS: ReportDef[] = [
  { slug: "staff-commission", title: "Staff commission report", group: "expenses", description: "Commission earned, reversed, paid out and pending per staff member, or every entry with its bill.",
    perm: "commissions.report", module: "commissions", defaultRange: "month", noLocation: true,
    links: [{ label: "Staff commissions", href: "/commissions", perm: "commissions.view_own" }],
    views: [{ value: "person", label: "Staff-wise", hint: "One row per person" }, { value: "entries", label: "Entries", hint: "Every earned / reversed line" }],
    params: async (session) => {
      return [{ key: "user", label: "Staff", options: (await commissionStaff(session)).map((u) => ({ value: String(u.id), label: u.name })), any: "Everyone" }];
    },
    run },
];
