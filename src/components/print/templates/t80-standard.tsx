/**
 * `t80.standard` — the 80 mm counter bill (docs/33 §4). P0: the same receipt the POS printed before.
 * The heading is the country's: Saudi Arabia prints "Simplified Tax Invoice" (ZATCA), others none.
 */
import type { SalePrintDoc } from "@/lib/print/doc";
import { printFormat } from "@/lib/print/format";
import { ReceiptAutoPrint } from "@/components/print/auto-print";

export const T80_CSS = `@media print { @page { size: 80mm auto; margin: 3mm; } body { background: #fff; } .no-print { display: none } } .receipt table { width: 100%; border-collapse: collapse } .receipt td { padding: 1px 0; vertical-align: top } .r { text-align: right } .c { text-align: center } .b { font-weight: 700 } hr { border: 0; border-top: 1px dashed #000; margin: 4px 0 }`;

export function T80Standard({ doc, autoClose = false }: { doc: SalePrintDoc; autoClose?: boolean }) {
  const f = printFormat(doc.locale);
  const s = doc.seller;
  const t = doc.totals;
  const small = { fontSize: "0.85em" } as const;
  return (
    <div className="receipt mx-auto bg-white p-3 font-mono text-[12px] leading-tight text-black" style={{ width: "72mm" }}>
      <style>{T80_CSS}</style>
      <div className="c b" style={{ fontSize: 15 }}>{s.name}</div>
      {s.thermalLine && <div className="c">{s.thermalLine}</div>}
      {s.taxNumber && <div className="c">{s.taxLabel}: {s.taxNumber}</div>}
      {doc.tax.zatca && <div className="c b">Simplified Tax Invoice · فاتورة ضريبية مبسطة</div>}
      {doc.tokenNo && (
        <>
          <hr />
          <div className="c b" style={{ fontSize: 22, padding: "2px 0" }}>TOKEN #{doc.tokenNo}</div>
          {doc.orderType && <div className="c text-[11px] uppercase tracking-wider">{doc.orderType}</div>}
        </>
      )}
      <hr />
      <table><tbody>
        <tr><td>Bill</td><td className="r b">{doc.number}</td></tr>
        <tr><td>Date</td><td className="r">{doc.dateTime}</td></tr>
        {doc.customer && <tr><td>Customer</td><td className="r">{doc.customer.name}{doc.customer.phone ? ` ${doc.customer.phone}` : ""}</td></tr>}
        <tr><td>Cashier</td><td className="r">{doc.preparedBy}</td></tr>
      </tbody></table>
      <hr />
      <table><thead><tr><td className="b">Item</td><td className="r b">Qty</td><td className="r b">Rate</td><td className="r b">Amt</td></tr></thead><tbody>
        {doc.lines.map((r) => (
          <tr key={r.id}>
            <td style={{ width: "44%" }}>
              {r.name}
              {r.note && <div style={{ ...small, whiteSpace: "pre-wrap" }}>{r.note}</div>}
              {r.usedNote && <div style={small}>{r.usedNote}</div>}
              {r.serials && <div style={{ ...small, wordBreak: "break-all" }}>{r.serials}</div>}
            </td>
            <td className="r">{r.qty}{r.unit ? ` ${r.unit}` : ""}</td>
            <td className="r">{r.rateInc}</td>
            <td className="r">{r.amount}</td>
          </tr>
        ))}
      </tbody></table>
      <hr />
      <table><tbody>
        <tr><td>Subtotal</td><td className="r">{f.money(t.subtotal)}</td></tr>
        {Number(t.discount) > 0 && <tr><td>Discount</td><td className="r">-{f.money(t.discount)}</td></tr>}
        {Math.abs(Number(t.roundOff)) >= 0.005 && <tr><td>Round off</td><td className="r">{f.money(t.roundOff)}</td></tr>}
        <tr><td className="b" style={{ fontSize: 15 }}>TOTAL</td><td className="r b" style={{ fontSize: 15 }}>{f.money(t.grand)}</td></tr>
        {doc.taxSummary.map((c) => <tr key={c.component + c.rate}><td>  {c.component} {c.rate}% (incl.)</td><td className="r">{f.money(c.amount)}</td></tr>)}
      </tbody></table>
      {doc.marginNote && <div style={{ ...small, marginTop: 3 }}>{doc.marginNote}</div>}
      <hr />
      <table><tbody>
        {doc.payments.map((p, i) => <tr key={i}><td>{p.method}</td><td className="r">{f.money(p.amount)}</td></tr>)}
        {Number(t.due) > 0.005 && <tr><td className="b">Balance due</td><td className="r b">{f.money(t.due)}</td></tr>}
      </tbody></table>
      <hr />
      {doc.repairNote && <><div className="c b">{doc.repairNote}</div><hr /></>}
      {doc.qr && <div className="c" style={{ margin: "4px auto", width: "32mm" }} dangerouslySetInnerHTML={{ __html: doc.qr.svg }} />}
      <div className="c">{doc.footer ?? "Thank you! Visit again."}</div>
      <ReceiptAutoPrint autoClose={autoClose} />
    </div>
  );
}
