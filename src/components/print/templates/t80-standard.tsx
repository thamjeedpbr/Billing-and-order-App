/**
 * `t80.standard` — the counter bill on 80 or 58 mm (docs/33 §2; width from the template's style). The heading is the
 * country's when it needs one (Saudi Arabia: simplified tax invoice) or the company's, else none; QR bottom-centre.
 * The company may reorder or hide the sections and use its own HTML header / footer.
 */
import { printFormat } from "@/lib/print/format";
import { heading, numberLabelOf, sellerNames } from "@/components/print/blocks/common";
import { F, Sections } from "@/components/print/blocks/a4";
import { TRow, ThermalFooter, ThermalHtml, ThermalLines, ThermalPayments, ThermalQr, ThermalSheet, YouSaved } from "@/components/print/blocks/thermal";
import { fieldShown } from "@/lib/print/settings";
import type { TemplateProps } from "./page";

export const T80_STANDARD_SECTIONS = ["header", "title", "token", "details", "items", "totals", "payments", "notes", "qr", "footer"] as const;

export function T80Standard({ doc, s, autoClose }: TemplateProps) {
  const f = printFormat(doc.locale, s.dateFormat);
  const sl = doc.seller;
  const t = doc.totals;
  // a heading only where the country asks for one, or the company set its own
  const bill = doc.kind === "pos_bill" || doc.kind === "sale_invoice";
  const h = doc.tax.zatca || s.headings[doc.kind]?.en || !bill ? heading(doc, { ...s, style: { ...s.style, language: doc.tax.zatca ? "bilingual" : s.style.language } }) : null;
  const n = sellerNames(doc, s);
  return (
    <ThermalSheet s={s} autoClose={autoClose} status={doc.status}>
      <Sections s={s} order={T80_STANDARD_SECTIONS} required={doc.tax.zatca ? ["title", "qr"] : []} parts={{
        header: s.header.mode === "html" && s.header.html ? <ThermalHtml doc={doc} s={s} which="header" /> : (<>
          <div className="c b" style={{ fontSize: 15 }}>{n.en}</div>
          {n.ar && <div className="c b ar">{n.ar}</div>}
          {sl.thermalLine && <F s={s} k="seller.contact"><div className="c">{sl.thermalLine}</div></F>}
          {s.header.lines.length > 0 && <F s={s} k="seller.lines">{s.header.lines.map((l, i) => <div key={i} className="c">{l}</div>)}</F>}
          {sl.taxNumber && <F s={s} k="seller.taxNo" need={doc.tax.zatca}><div className="c">{sl.taxLabel}: {sl.taxNumber}</div></F>}
        </>),
        title: h ? <div className="c b">{h.en}{h.ar ? ` · ${h.ar}` : ""}</div> : null,
        token: doc.tokenNo ? (<>
          <hr />
          <div className="c b" style={{ fontSize: 22, padding: "2px 0" }}>TOKEN #{doc.tokenNo}</div>
          {doc.orderType && <div className="c text-[11px] uppercase tracking-wider">{doc.orderType}</div>}
        </>) : null,
        details: (<>
          <hr />
          <table><tbody>
            <tr><td>{bill ? "Bill" : numberLabelOf(doc.kind)}</td><td className="r b">{doc.number}</td></tr>
            <TRow s={s} k="meta.date" need={doc.tax.zatca} label="Date" value={f.dateTime(doc.date)} />
            {doc.refs.map((r) => <TRow key={r.label} s={s} k="meta.refs" label={r.label} value={r.value} />)}
            {doc.customer && <TRow s={s} k="details.customer" label="Customer" value={<>{doc.customer.name}{doc.customer.phone && <F s={s} k="party.phone" inline>{` ${doc.customer.phone}`}</F>}</>} />}
            {doc.preparedBy && <TRow s={s} k="details.preparedBy" label="Cashier" value={doc.preparedBy} />}
          </tbody></table>
        </>),
        items: <><hr /><ThermalLines doc={doc} s={s} /></>,
        totals: (<>
          <hr />
          <table><tbody>
            <TRow s={s} k="totals.subtotal" label="Subtotal" value={f.money(t.subtotal)} />
            {Number(t.discount) > 0 && <TRow s={s} k="totals.discount" label="Discount" value={`-${f.money(t.discount)}`} />}
            {Math.abs(Number(t.roundOff)) >= 0.005 && <TRow s={s} k="totals.roundOff" label="Round off" value={f.money(t.roundOff)} />}
            <tr><td className="b" style={{ fontSize: 15 }}>TOTAL</td><td className="r b" style={{ fontSize: 15 }}>{f.money(t.grand)}</td></tr>
            {fieldShown(s, "totals.taxSummary") && doc.taxSummary.map((c) => <TRow key={c.component + c.rate} s={s} k="totals.taxSummary" label={`  ${c.component} ${c.rate}% (incl.)`} value={f.money(c.amount)} />)}
          </tbody></table>
          <YouSaved doc={doc} f={f} />
          {doc.marginNote && <div style={{ fontSize: "0.85em", marginTop: 3 }}>{doc.marginNote}</div>}
        </>),
        payments: <><hr /><ThermalPayments doc={doc} f={f} s={s} /></>,
        notes: doc.repairNote ? <><hr /><div className="c b">{doc.repairNote}</div></> : null,
        qr: <><hr /><ThermalQr doc={doc} s={s} /></>,
        footer: <ThermalFooter doc={doc} s={s} />,
      }} />
    </ThermalSheet>
  );
}
