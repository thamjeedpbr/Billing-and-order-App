/**
 * `t80.india` — India GST on 80 mm (docs/33 §2): GSTIN, HSN and rate under each line, a CGST / SGST (or IGST)
 * summary, "Bill of supply" when no GST is charged, the e-invoice QR bottom-centre.
 */
import { printFormat } from "@/lib/print/format";
import { heading, sellerNames } from "@/components/print/blocks/common";
import { Sections } from "@/components/print/blocks/a4";
import { ThermalFooter, ThermalHtml, ThermalLines, ThermalPayments, ThermalQr, ThermalSheet } from "@/components/print/blocks/thermal";
import type { TemplateProps } from "./page";

export const T80_INDIA_SECTIONS = ["header", "title", "token", "details", "items", "totals", "summary", "payments", "notes", "qr", "footer"] as const;

export function T80India({ doc, s, autoClose }: TemplateProps) {
  const f = printFormat(doc.locale, s.dateFormat);
  const sl = doc.seller;
  const t = doc.totals;
  const h = heading(doc, s);
  const n = sellerNames(doc, s);
  const igst = doc.interState;
  const sh = { ...s, columns: { ...s.columns, hsn: true } };
  return (
    <ThermalSheet s={sh} autoClose={autoClose}>
      <Sections s={s} order={T80_INDIA_SECTIONS} required={["title"]} parts={{
        header: s.header.mode === "html" && s.header.html ? <ThermalHtml doc={doc} s={s} which="header" /> : (<>
          <div className="c b" style={{ fontSize: 15 }}>{n.en}</div>
          {sl.thermalLine && <div className="c">{sl.thermalLine}</div>}
          {sl.taxNumber && <div className="c">GSTIN: {sl.taxNumber}</div>}
          {sl.stateLabel && <div className="c">State: {sl.stateLabel}</div>}
        </>),
        title: <div className="c b" style={{ marginTop: 3 }}>{h.en}</div>,
        token: doc.tokenNo ? <><hr /><div className="c b" style={{ fontSize: 22 }}>TOKEN #{doc.tokenNo}</div></> : null,
        details: (<>
          <hr />
          <table><tbody>
            <tr><td>Bill</td><td className="r b">{doc.number}</td></tr>
            <tr><td>Date</td><td className="r">{f.dateTime(doc.date)}</td></tr>
            {doc.customer && <tr><td>Customer</td><td className="r">{doc.customer.name}</td></tr>}
            {doc.customer?.taxNumber && <tr><td>GSTIN</td><td className="r">{doc.customer.taxNumber}</td></tr>}
            {doc.placeOfSupply && <tr><td>Place of supply</td><td className="r">{doc.placeOfSupply}</td></tr>}
            {doc.preparedBy && <tr><td>Cashier</td><td className="r">{doc.preparedBy}</td></tr>}
          </tbody></table>
        </>),
        items: <><hr /><ThermalLines doc={doc} s={sh} /></>,
        totals: (<>
          <hr />
          <table><tbody>
            <tr><td>Taxable value</td><td className="r">{f.money(t.taxableCharged)}</td></tr>
            {doc.flags.showTax && (igst
              ? <tr><td>IGST</td><td className="r">{f.money(t.gst?.igst)}</td></tr>
              : <><tr><td>CGST</td><td className="r">{f.money(t.gst?.cgst)}</td></tr><tr><td>SGST</td><td className="r">{f.money(t.gst?.sgst)}</td></tr></>)}
            {Number(t.discount) > 0 && <tr><td>Discount</td><td className="r">-{f.money(t.discount)}</td></tr>}
            {Math.abs(Number(t.roundOff)) >= 0.005 && <tr><td>Round off</td><td className="r">{f.money(t.roundOff)}</td></tr>}
            <tr><td className="b" style={{ fontSize: 15 }}>TOTAL</td><td className="r b" style={{ fontSize: 15 }}>{f.money(t.grand)}</td></tr>
          </tbody></table>
        </>),
        summary: doc.flags.showTax && doc.hsnSummary.length > 1 ? (<>
          <hr />
          <table><thead><tr><td className="b">HSN</td><td className="r b">Rate</td><td className="r b">Taxable</td><td className="r b">Tax</td></tr></thead><tbody>
            {doc.hsnSummary.map((r) => <tr key={r.hsn + r.rate}><td>{r.hsn}</td><td className="r">{r.rate}%</td><td className="r">{r.taxable}</td><td className="r">{r.tax}</td></tr>)}
          </tbody></table>
        </>) : null,
        payments: (<>
          {doc.marginNote && <div style={{ fontSize: "0.85em", marginTop: 3 }}>{doc.marginNote}</div>}
          <hr />
          <ThermalPayments doc={doc} f={f} s={s} />
        </>),
        notes: doc.repairNote ? <><hr /><div className="c b">{doc.repairNote}</div></> : null,
        qr: <><hr /><ThermalQr doc={doc} s={s} /></>,
        footer: <ThermalFooter doc={doc} s={s} />,
      }} />
    </ThermalSheet>
  );
}
