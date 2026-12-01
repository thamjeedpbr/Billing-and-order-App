/**
 * Thermal (80 / 58 mm) blocks (docs/33 §2): the receipt sheet, item rows, totals, QR bottom-centre, footer.
 * Same contract as the A4 blocks: a PrintDoc + the template's settings, no maths.
 */
import type { PrintDoc } from "@/lib/print/doc";
import type { PrintFormat } from "@/lib/print/format";
import type { TemplateSettings } from "@/lib/print/settings";
import { ReceiptAutoPrint } from "@/components/print/auto-print";
import { QR_MM, qrOf } from "./common";

export const thermalCss = (s: TemplateSettings) => `@media print { @page { size: ${s.style.width}mm auto; margin: ${s.style.width === 58 ? 2 : 3}mm; } body { background: #fff; } .no-print { display: none } } .receipt table { width: 100%; border-collapse: collapse } .receipt td { padding: 1px 0; vertical-align: top } .r { text-align: right } .c { text-align: center } .b { font-weight: 700 } hr { border: 0; border-top: 1px dashed #000; margin: 4px 0 } .receipt .ar { direction: rtl; font-family: "Noto Naskh Arabic", "Geeza Pro", Arial, sans-serif } .receipt .bx { border: 1px solid #000; padding: 2px 4px; margin-top: -1px }`;

export function ThermalSheet({ s, autoClose, children }: { s: TemplateSettings; autoClose?: boolean; children: React.ReactNode }) {
  const w = s.style.width === 58 ? "52mm" : "72mm";
  const size = s.style.width === 58 ? "text-[10.5px]" : "text-[12px]";
  return (
    <div className={`receipt mx-auto bg-white p-3 font-mono ${size} leading-tight text-black`} style={{ width: w }}>
      <style>{thermalCss(s)}</style>
      {children}
      <ReceiptAutoPrint autoClose={autoClose} />
    </div>
  );
}

/** The QR, centred, sized for the paper. */
export function ThermalQr({ doc, s }: { doc: PrintDoc; s: TemplateSettings }) {
  const qr = qrOf(doc, s);
  if (!qr) return null;
  const mm = Math.min(QR_MM[s.qr.size] + 4, s.style.width === 58 ? 34 : 44);
  return <div className="c" style={{ margin: "4px auto", width: `${mm}mm` }} dangerouslySetInnerHTML={{ __html: qr.svg }} />;
}

/** The bill's footer: the template's text, else Settings › Receipt's, else the stock line. */
export const footerText = (doc: PrintDoc, s: TemplateSettings) => s.footer.text || doc.footer || "Thank you! Visit again.";

export function ThermalLines({ doc, s }: { doc: PrintDoc; s: TemplateSettings }) {
  const small = { fontSize: "0.85em" } as const;
  return (
    <table><thead><tr><td className="b">Item</td><td className="r b">Qty</td><td className="r b">Rate</td><td className="r b">Amt</td></tr></thead><tbody>
      {doc.lines.map((r) => (
        <tr key={r.id}>
          <td style={{ width: "44%" }}>
            {r.name}
            {s.columns.hsn && doc.tax.india && r.hsn && <div style={small}>HSN {r.hsn} · {r.taxRate}%</div>}
            {r.note && <div style={{ ...small, whiteSpace: "pre-wrap" }}>{r.note}</div>}
            {r.usedNote && <div style={small}>{r.usedNote}</div>}
            {s.columns.serial && r.serials && <div style={{ ...small, wordBreak: "break-all" }}>{r.serials}</div>}
          </td>
          <td className="r">{r.qty}{r.unit ? ` ${r.unit}` : ""}</td>
          <td className="r">{r.rateInc}</td>
          <td className="r">{r.amount}</td>
        </tr>
      ))}
    </tbody></table>
  );
}

export function ThermalPayments({ doc, f, s }: { doc: PrintDoc; f: PrintFormat; s: TemplateSettings }) {
  if (!s.totals.showPaidAndDue) return null;
  return (
    <table><tbody>
      {doc.payments.map((p, i) => <tr key={i}><td>{p.method}</td><td className="r">{f.money(p.amount)}</td></tr>)}
      {Number(doc.totals.due) > 0.005 && <tr><td className="b">Balance due</td><td className="r b">{f.money(doc.totals.due)}</td></tr>}
    </tbody></table>
  );
}
