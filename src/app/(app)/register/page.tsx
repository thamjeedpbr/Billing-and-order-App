import { requirePermission, can } from "@/lib/auth/session";
import { currentRegister, registerHistory } from "@/lib/services/register";
import { inventoryOptions } from "@/lib/services/inventory";
import { Badge, PageHeader } from "@/components/ui";
import { OpenRegisterCard, RegisterSummary } from "@/components/pos/RegisterPanel";
import { fmt } from "@/components/documents/money";

export default async function RegisterPage() {
  const session = await requirePermission("cash_register.view_own");
  const [reg, history, o] = await Promise.all([currentRegister(session), registerHistory(session), inventoryOptions(session)]);
  const sym = o.sym;
  return (
    <div>
      <PageHeader title="Cash register" subtitle={reg ? "Your register is open" : "No open register"} />
      <div className="mb-4">{reg ? <RegisterSummary reg={reg} sym={sym} /> : can(session, "cash_register.open") ? <OpenRegisterCard locations={o.locations} defaultLocationId={o.defaultLocationId} sym={sym} /> : <p className="text-[13px] text-ink-soft">You cannot open a register.</p>}</div>
      <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wider text-ink-soft">History</h2>
      <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
        <table className="dt"><thead><tr><th>#</th><th>Cashier</th><th>Location</th><th>Opened</th><th>Closed</th><th className="num">Opening</th><th className="num">Sales</th><th className="num">Expected</th><th className="num">Counted</th><th className="num">Variance</th><th>Status</th></tr></thead><tbody>
          {history.map(({ r, user, location }) => { const v = r.closingAmount != null && r.expectedAmount != null ? Number(r.closingAmount) - Number(r.expectedAmount) : null; const sm = r.summary as { salesTotal?: string } | null; return (
            <tr key={r.id}><td className="tabular-nums">{r.id}</td><td>{user}</td><td>{location}</td><td className="tabular-nums">{new Date(r.openedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</td><td className="tabular-nums">{r.closedAt ? new Date(r.closedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—"}</td>
              <td className="num">{fmt(r.openingAmount, sym)}</td><td className="num">{sm?.salesTotal ? fmt(sm.salesTotal, sym) : "—"}</td><td className="num">{r.expectedAmount ? fmt(r.expectedAmount, sym) : "—"}</td><td className="num">{r.closingAmount ? fmt(r.closingAmount, sym) : "—"}</td>
              <td className={`num ${v == null ? "" : Math.abs(v) < 0.5 ? "text-accent" : "text-red-700"}`}>{v == null ? "—" : `${v >= 0 ? "+" : "−"}${fmt(Math.abs(v), sym)}`}</td><td>{r.status === "open" ? <Badge tone="green">open</Badge> : <Badge>closed</Badge>}{r.closingNote && <div className="text-[11px] text-ink-soft">{r.closingNote}</div>}</td></tr>); })}
          {history.length === 0 && <tr><td colSpan={11} className="py-6 text-center text-ink-soft">No registers yet.</td></tr>}
        </tbody></table>
      </div>
    </div>
  );
}
