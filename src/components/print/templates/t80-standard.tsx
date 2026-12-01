/**
 * `t80.standard` — the counter bill on 80 or 58 mm (docs/33 §2; width from the template's style). The heading is the
 * country's when it needs one (Saudi Arabia: simplified tax invoice) or the company's, else none; QR bottom-centre.
 */
import { printFormat } from "@/lib/print/format";
import { heading, numberLabelOf, sellerNames } from "@/components/print/blocks/common";
import { ThermalLines, ThermalPayments, ThermalQr, ThermalSheet, footerText } from "@/components/print/blocks/thermal";
import type { TemplateProps } from "./page";

export function T80Standard({ doc, s, autoClose }: TemplateProps) {
  const f = printFormat(doc.locale, s.dateFormat);
  const sl = doc.seller;
  const t = doc.totals;
  // a heading only where the country asks for one, or the company set its own
  const bill = doc.kind === "pos_bill" || doc.kind === "sale_invoice";
  const h = doc.tax.zatca || s.headings[doc.kind]?.en || !bill ? heading(doc, { ...s, style: { ...s.style, language: doc.tax.zatca ? "bilingual" : s.style.language } }) : null;
  const n = sellerNames(doc, s);
  return (
    <ThermalSheet s={s} autoClose={autoClose}>
      <div className="c b" style={{ fontSize: 15 }}>{n.en}</div>
      {n.ar && <div className="c b ar">{n.ar}</div>}
      {sl.thermalLine && <div className="c">{sl.thermalLine}</div>}
      {s.header.lines.map((l, i) => <div key={i} className="c">{l}</div>)}
      {s.header.showTaxNo && sl.taxNumber && <div className="c">{sl.taxLabel}: {sl.taxNumber}</div>}
      {h && <div className="c b">{h.en}{h.ar ? ` · ${h.ar}` : ""}</div>}
      {doc.tokenNo && (
        <>
          <hr />
          <div className="c b" style={{ fontSize: 22, padding: "2px 0" }}>TOKEN #{doc.tokenNo}</div>
          {doc.orderType && <div className="c text-[11px] uppercase tracking-wider">{doc.orderType}</div>}
        </>
      )}
      <hr />
      <table><tbody>
        <tr><td>{bill ? "Bill" : numberLabelOf(doc.kind)}</td><td className="r b">{doc.number}</td></tr>
        <tr><td>Date</td><td className="r">{f.dateTime(doc.date)}</td></tr>
        {doc.refs.map((r) => <tr key={r.label}><td>{r.label}</td><td className="r">{r.value}</td></tr>)}
        {doc.customer && <tr><td>Customer</td><td className="r">{doc.customer.name}{s.party.showPhone && doc.customer.phone ? ` ${doc.customer.phone}` : ""}</td></tr>}
        {doc.preparedBy && <tr><td>Cashier</td><td className="r">{doc.preparedBy}</td></tr>}
      </tbody></table>
      <hr />
      <ThermalLines doc={doc} s={s} />
      <hr />
      <table><tbody>
        <tr><td>Subtotal</td><td className="r">{f.money(t.subtotal)}</td></tr>
        {Number(t.discount) > 0 && <tr><td>Discount</td><td className="r">-{f.money(t.discount)}</td></tr>}
        {Math.abs(Number(t.roundOff)) >= 0.005 && <tr><td>Round off</td><td className="r">{f.money(t.roundOff)}</td></tr>}
        <tr><td className="b" style={{ fontSize: 15 }}>TOTAL</td><td className="r b" style={{ fontSize: 15 }}>{f.money(t.grand)}</td></tr>
        {s.totals.taxSummary && doc.taxSummary.map((c) => <tr key={c.component + c.rate}><td>  {c.component} {c.rate}% (incl.)</td><td className="r">{f.money(c.amount)}</td></tr>)}
      </tbody></table>
      {doc.marginNote && <div style={{ fontSize: "0.85em", marginTop: 3 }}>{doc.marginNote}</div>}
      <hr />
      <ThermalPayments doc={doc} f={f} s={s} />
      <hr />
      {doc.repairNote && <><div className="c b">{doc.repairNote}</div><hr /></>}
      <ThermalQr doc={doc} s={s} />
      <div className="c" style={{ whiteSpace: "pre-wrap" }}>{footerText(doc, s)}</div>
    </ThermalSheet>
  );
}
