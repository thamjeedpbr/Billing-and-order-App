/**
 * `t80.saudi` — Saudi Arabia on 80 mm, boxed and bilingual (docs/33 §2): simplified tax invoice / credit note with the
 * seller's VAT no., every total in a box with its Arabic label, and a large ZATCA QR bottom-centre.
 */
import { printFormat } from "@/lib/print/format";
import { AR, heading, numberLabelOf, sellerNames } from "@/components/print/blocks/common";
import { F, Sections, totalRows } from "@/components/print/blocks/a4";
import { FieldSlot } from "@/components/print/arrange";
import { fieldShown } from "@/lib/print/settings";
import { ZATCA_TOTALS } from "./a4-saudi";
import { ThermalFooter, ThermalHtml, ThermalLines, ThermalPayments, ThermalQr, ThermalSheet } from "@/components/print/blocks/thermal";
import type { TemplateProps } from "./page";

export const T80_SAUDI_SECTIONS = ["header", "title", "details", "token", "items", "totals", "payments", "notes", "qr", "footer"] as const;
/** ZATCA: heading, VAT no. / number / date and the QR always print */
export const T80_SAUDI_REQUIRED = ["title", "details", "qr"] as const;

/** `k`: the company may take it off (FIELD_LABEL); none = always printed. */
function Box({ en, ar, value, strong, k }: { en: string; ar?: string; value: string; strong?: boolean; k?: string }) {
  return (
    <div className="bx" style={strong ? { fontWeight: 700, fontSize: 14 } : undefined}>
      <FieldSlot k={k}>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8em" }}><span>{en}</span>{ar && <span className="ar">{ar}</span>}</div>
        <div className="r">{value}</div>
      </FieldSlot>
    </div>
  );
}

export function T80Saudi({ doc, s, autoClose }: TemplateProps) {
  const f = printFormat(doc.locale, s.dateFormat);
  const sl = doc.seller;
  const h = heading(doc, { ...s, style: { ...s.style, language: "bilingual" } });
  const n = sellerNames(doc, s);
  const sq = { ...s, qr: { ...s.qr, size: "large" as const } };
  return (
    <ThermalSheet s={sq} autoClose={autoClose}>
      <Sections s={s} order={T80_SAUDI_SECTIONS} required={T80_SAUDI_REQUIRED} parts={{
        header: s.header.mode === "html" && s.header.html ? <ThermalHtml doc={doc} s={s} which="header" /> : (<>
          <div className="c b" style={{ fontSize: 15 }}>{n.en}</div>
          {n.ar && <div className="c b ar" style={{ fontSize: 15 }}>{n.ar}</div>}
          {sl.thermalLine && <F s={s} k="seller.contact"><div className="c">{sl.thermalLine}</div></F>}
          {sl.address && <F s={s} k="seller.address"><div className="c" style={{ fontSize: "0.85em" }}>{sl.address}</div></F>}
        </>),
        title: <div className="c b" style={{ margin: "4px 0", fontSize: 13 }}>{h.en}<div className="ar">{h.ar}</div></div>,
        details: (<>
          <Box en="VAT no." ar={AR.vat} value={sl.taxNumber || "—"} />
          {sl.crn && fieldShown(s, "seller.crNo") && <Box en="CR no." ar={AR.crn} value={sl.crn} k="seller.crNo" />}
          <Box en={numberLabelOf(doc.kind)} ar={AR.number} value={doc.number} />
          <Box en="Date" ar={AR.date} value={f.dateTime(doc.date)} />
          {fieldShown(s, "meta.refs") && doc.refs.map((r) => <Box key={r.label} en={r.label} ar={r.labelAr ?? undefined} value={r.value} k="meta.refs" />)}
          {doc.customer && fieldShown(s, "details.customer") && <Box en="Customer" ar={AR.buyer} value={[doc.customer.name, doc.customer.taxNumber].filter(Boolean).join(" · ")} k="details.customer" />}
        </>),
        token: doc.tokenNo ? <div className="c b" style={{ fontSize: 20, padding: "4px 0" }}>TOKEN #{doc.tokenNo}</div> : null,
        items: <><hr /><ThermalLines doc={doc} s={s} /></>,
        totals: <><hr />{totalRows(doc, f, s, ZATCA_TOTALS).filter((r) => !/^Paid|^Balance/.test(r.label)).map((r, i) => <Box key={i} en={r.label} ar={r.ar ? AR[r.ar] : undefined} value={r.value} strong={r.grand} k={r.k} />)}</>,
        payments: <><hr /><ThermalPayments doc={doc} f={f} s={s} /></>,
        notes: doc.repairNote ? <><hr /><div className="c b">{doc.repairNote}</div></> : null,
        qr: <ThermalQr doc={doc} s={sq} />,
        footer: <ThermalFooter doc={doc} s={s} />,
      }} />
    </ThermalSheet>
  );
}
