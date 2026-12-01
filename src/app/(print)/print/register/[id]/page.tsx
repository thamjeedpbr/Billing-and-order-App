import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth/session";
import { registerReport } from "@/lib/services/register-report";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";
import { printShell } from "@/lib/print/shell";
import { PrintShell } from "@/components/print/templates/shell";

/**
 * The cash register's day report on the 80 mm receipt printer: sales, payment methods, money in / out, expenses,
 * the drawer count and items sold. Opened from Simple POS at close (and from the register history); auto-prints.
 * `?items=0` leaves out the item list.
 */
type Row = { label: string; sub?: string | null; amount: string };
/** One section (money received, expenses…) with its rows and total; nothing when empty. */
function List({ title, rows, sym }: { title: string; rows: Row[]; sym: string }) {
  if (rows.length === 0) return null;
  return (
    <>
      <div className="b" style={{ marginTop: 2 }}>{title}</div>
      <table><tbody>
        {rows.map((x, i) => (
          <tr key={i}><td style={{ width: "68%" }}>{x.label}{x.sub ? <div style={{ fontSize: 10 }}>{x.sub}</div> : null}</td><td className="r">{fmt(x.amount, sym)}</td></tr>
        ))}
        <tr><td className="b">Total</td><td className="r b">{fmt(rows.reduce((a, x) => a + Number(x.amount), 0), sym)}</td></tr>
      </tbody></table>
      <hr />
    </>
  );
}

export default async function RegisterReportPrint({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ items?: string }> }) {
  const { id } = await params;
  const { items: showItems } = await searchParams;
  const session = await requireSession();
  const rep = await registerReport(session, Number(id));
  if (!rep) notFound();
  const b = session.business!;
  const sym = b.currencySymbol;
  const m = (v: string | number) => fmt(v, sym);
  const shell = await printShell(session, { kind: "register_close", paper: "thermal" });
  const diff = rep.cash.diff != null ? Number(rep.cash.diff) : null;

  return (
    <PrintShell head={shell.head} s={shell.s} paper="thermal" footer={false} title={{ en: rep.status === "open" ? "Day report (register open)" : "Day report", ar: null }}
      meta={[["Register #", String(rep.id)], ["Branch", rep.location], ["Cashier", rep.cashier], ["Opened", fmtDateTime(rep.openedAt)], [rep.closedAt ? "Closed" : "Printed", fmtDateTime(rep.closedAt ?? new Date())]]}>
      <div className="b">SALES</div>
      <table><tbody>
        <tr><td>Bills</td><td className="r">{rep.sales.bills}</td></tr>
        <tr><td className="b">Sales total</td><td className="r b">{m(rep.sales.total)}</td></tr>
        {Number(rep.sales.discount) > 0.005 && <tr><td>Discount given</td><td className="r">{m(rep.sales.discount)}</td></tr>}
        {rep.sales.cancelled > 0 && <tr><td>Cancelled bills ({rep.sales.cancelled})</td><td className="r">{m(rep.sales.cancelledTotal)}</td></tr>}
      </tbody></table>
      <hr />
      {rep.byMethod.length > 0 && (
        <>
          <div className="b">BY PAYMENT METHOD</div>
          <table><tbody>
            <tr><td style={{ fontSize: 10 }}></td><td className="r" style={{ fontSize: 10 }}>In</td><td className="r" style={{ fontSize: 10 }}>Out</td></tr>
            {rep.byMethod.map((x) => (
              <tr key={x.method}><td>{x.method}</td><td className="r">{m(x.received)}</td><td className="r">{Number(x.paidOut) > 0.005 ? m(x.paidOut) : "—"}</td></tr>
            ))}
          </tbody></table>
          <hr />
        </>
      )}
      <List sym={sym} title="MONEY RECEIVED" rows={rep.received.map((x) => ({ label: x.who, sub: [x.what, x.method].filter(Boolean).join(" · "), amount: x.amount }))} />
      <List sym={sym} title="EXPENSES" rows={rep.expenses.map((x) => ({ label: x.head, sub: [x.note, x.method].filter(Boolean).join(" · "), amount: x.amount }))} />
      <List sym={sym} title="MONEY PAID OUT" rows={rep.paidOut.map((x) => ({ label: x.who, sub: [x.what, x.method].filter(Boolean).join(" · "), amount: x.amount }))} />
      <List sym={sym} title="REFUNDS" rows={rep.refunds.map((x) => ({ label: x.who, sub: [x.what, x.method].filter(Boolean).join(" · "), amount: x.amount }))} />
      <div className="b">CASH IN DRAWER</div>
      <table><tbody>
        <tr><td>Opening cash</td><td className="r">{m(rep.cash.opening)}</td></tr>
        <tr><td>Cash in − out</td><td className="r">{Number(rep.cash.net) < 0 ? "−" : ""}{m(Math.abs(Number(rep.cash.net)))}</td></tr>
        <tr><td className="b">Should be</td><td className="r b">{m(rep.cash.expected)}</td></tr>
        {rep.cash.counted != null && <tr><td>Counted</td><td className="r">{m(rep.cash.counted)}</td></tr>}
        {diff != null && <tr><td className="b">{Math.abs(diff) < 0.005 ? "Matches" : diff < 0 ? "Short" : "Extra"}</td><td className="r b">{m(Math.abs(diff))}</td></tr>}
      </tbody></table>
      {rep.note && <div style={{ marginTop: 2 }}>Note: {rep.note}</div>}
      <hr />
      {showItems !== "0" && rep.items.length > 0 && (
        <>
          <div className="b">ITEMS SOLD</div>
          <table><tbody>
            {rep.items.map((x, i) => (
              <tr key={i}><td style={{ width: "58%" }}>{x.name}</td><td className="r">{Number(x.qty)}{x.unit ? ` ${x.unit}` : ""}</td><td className="r">{m(x.amount)}</td></tr>
            ))}
          </tbody></table>
          <hr />
        </>
      )}
      <div className="c" style={{ fontSize: 10 }}>Printed {fmtDateTime(new Date())}</div>
    </PrintShell>
  );
}
