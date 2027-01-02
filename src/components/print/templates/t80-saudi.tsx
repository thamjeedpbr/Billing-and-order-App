/**
 * `t80.saudi` — Saudi Arabia on 80 mm (docs/33 §2): simplified tax invoice / credit note, English and Arabic side by
 * side. Standard header (logo, Arabic and English name, national address), VAT and CR no., the heading in a solid band,
 * bill details as EN · value · AR rows (the customer's phone only when the bill has one), bilingual item table, VAT
 * total and a boxed total incl. VAT, then payments, the ZATCA QR and the thank-you.
 *
 * `t80.saudi-top` — the same bill with the header as most Saudi shops print it (docs/34): the heading on one line at the
 * top ("SIMPLIFIED TAX INVOICE - فاتورة ضريبية مبسطة"), then logo, names, national address and the VAT and CR no. as
 * "VAT NO - … - الرقم الضريبي". Under the company's own HTML header (or with the header hidden) it falls back to the
 * VAT / CR rows and the heading band, so ZATCA's fields always print.
 */
import { printFormat } from "@/lib/print/format";
import type { PrintDoc } from "@/lib/print/doc";
import { AR, heading, label, lineDiscountText, numberLabelOf, sellerNames } from "@/components/print/blocks/common";
import { F, Sections, totalRows } from "@/components/print/blocks/a4";
import { ColumnHead, FieldSlot } from "@/components/print/arrange";
import { fieldShown, orderColumns, type TemplateSettings } from "@/lib/print/settings";
import { ZATCA_TOTALS } from "./a4-saudi";
import { LoyaltyLine, ThermalHtml, ThermalQr, ThermalSheet, customFooter } from "@/components/print/blocks/thermal";
import type { TemplateProps } from "./page";

export const T80_SAUDI_SECTIONS = ["header", "title", "details", "token", "items", "totals", "payments", "notes", "qr", "footer"] as const;
/** ZATCA: heading, VAT no. / number / date and the QR always print */
export const T80_SAUDI_REQUIRED = ["title", "details", "qr"] as const;

const CSS = `
  .sa80 .num { font-variant-numeric: tabular-nums; direction: ltr; unicode-bidi: isolate; }
  .sa80 .rows { display: grid; grid-template-columns: auto 1fr auto; gap: 1px 6px; align-items: baseline; }
  .sa80 .rows .v { text-align: center; font-weight: 700; overflow-wrap: anywhere; }
  .sa80 .rows .l, .sa80 .rows .a { white-space: nowrap; font-size: .92em; }
  .sa80 .nw { white-space: nowrap; }
  .sa80.w58 .rows .l, .sa80.w58 .rows .a { white-space: normal; }
  .sa80 .rows .a { text-align: right; }
  .sa80 .band { background: #000; color: #fff; text-align: center; font-weight: 800; padding: 4px; margin: 6px 0; font-size: 1.08em; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .sa80 .band .ar { display: block; }
  .sa80 hr.solid { border-top: 1.5px solid #000; }
  .sa80 table.it th { font-weight: 700; padding: 0 0 2px; vertical-align: bottom; line-height: 1.15; border-bottom: 1.5px solid #000; }
  .sa80 table.it th .ar { display: block; font-weight: 600; font-size: .9em; }
  .sa80 table.it th.l, .sa80 table.it th.l .ar { text-align: left; }
  .sa80 table.it td { padding: 3px 0 2px; border-bottom: 1px dotted #000; }
  .sa80 table.it .q { text-align: center; }
  .sa80 table.it td.r { padding-left: 4px; }
  .sa80 .tot { display: grid; grid-template-columns: 1fr auto; gap: 1px 6px; margin-top: 5px; align-items: center; }
  .sa80 .tot .ar { display: block; font-size: .9em; text-align: left; }
  .sa80 .grand { display: flex; justify-content: space-between; align-items: center; border: 2px solid #000; padding: 4px 6px; margin-top: 5px; font-weight: 800; }
  .sa80 .grand .ar { display: block; text-align: left; }
  .sa80 .grand .val { font-size: 1.5em; }
  .sa80 .small { font-size: .88em; }
  .sa80 .top { text-align: center; font-weight: 700; text-transform: uppercase; white-space: nowrap; font-size: .95em; padding-bottom: 4px; margin-bottom: 6px; border-bottom: 1.5px solid #000; }
  .sa80.w58 .top { white-space: normal; }
  .sa80 .ids { text-align: center; margin-top: 4px; }
  .sa80 .ids > div { white-space: nowrap; }
  .sa80.w58 .ids > div { white-space: normal; }
`;

/** EN label · value · AR label on one row; `k`: the company may take it off (FIELD_LABEL), none = always printed. */
function Row({ s, en, ar, value, k, num }: { s: TemplateSettings; en: string; ar: string; value: React.ReactNode; k?: string; num?: boolean }) {
  if (k && !fieldShown(s, k)) return null;
  return (<>
    <span className="l"><FieldSlot k={k} inline>{en}</FieldSlot></span>
    <span className={`v ${num ? "num" : ""}`}>{value}</span>
    <span className="a ar">{ar}</span>
  </>);
}

/** The one VAT rate every taxed line has (15), else null: "VAT 15%" and "Prices include VAT 15%". */
const oneRate = (doc: PrintDoc) => {
  const rates = new Set(doc.lines.filter((l) => !l.margin).map((l) => l.taxRate));
  return rates.size === 1 ? [...rates][0]! : null;
};

export function T80Saudi(p: TemplateProps) { return <Saudi80 {...p} top={false} />; }
export function T80SaudiTop(p: TemplateProps) { return <Saudi80 {...p} top />; }

function Saudi80({ doc, s, autoClose, top }: TemplateProps & { top: boolean }) {
  const f = printFormat(doc.locale, s.dateFormat);
  const sl = doc.seller;
  const bi = { ...s, style: { ...s.style, language: "bilingual" as const } };
  const h = heading(doc, bi);
  const n = sellerNames(doc, bi);
  const sq = { ...s, qr: { ...s.qr, size: "large" as const } };
  const logo = s.header.logoUrl || sl.logoUrl;
  const rate = oneRate(doc);
  const c = doc.customer;
  const ownHtml = s.header.mode === "html" && !!s.header.html;
  // t80.saudi-top: the standard header carries the heading (top line) and the VAT / CR no.; else the Heading section prints them
  const stdHeader = top && !ownHtml && !s.layout.hidden.includes("header");
  const ids = (<>
    <div className="num"><span>VAT NO - </span><b>{sl.taxNumber || "—"}</b> - <span className="ar">{AR.vat}</span></div>
    {sl.crn && <F s={s} k="seller.crNo"><div className="num"><span>CR NO - </span><b>{sl.crn}</b> - <span className="ar">{AR.crn}</span></div></F>}
  </>);
  const totals = totalRows(doc, f, s, ZATCA_TOTALS).filter((r) => !/^Paid|^Balance/.test(r.label));
  const grand = totals.find((r) => r.grand);
  // "Items total" says the same as the grand total on a bill with no discount or charges
  const rest = totals.filter((r) => !r.grand && !(r.k === "totals.itemsTotal" && r.value === grand?.value));
  const totalLabel = (r: (typeof totals)[number]) =>
    r.label === "Taxable value" ? { en: "Total excl. VAT", ar: "الإجمالي غير شامل الضريبة" }
      : r.label === "Tax" ? { en: rate != null ? `VAT ${rate}%` : "VAT", ar: rate != null ? `ضريبة القيمة المضافة ${rate}٪` : AR.totalVat }
        : { en: r.label, ar: r.ar ? AR[r.ar] : "" };
  return (
    <ThermalSheet s={sq} autoClose={autoClose} status={doc.status}>
      <style>{CSS}</style>
      <div className={`sa80 ${s.style.width === 58 ? "w58" : ""}`}>
        <Sections s={s} order={T80_SAUDI_SECTIONS} required={T80_SAUDI_REQUIRED} parts={{
          // the standard header, filled in from Business profile and Settings › ZATCA; or the company's own HTML
          header: ownHtml ? <ThermalHtml doc={doc} s={s} which="header" /> : (<>
            {stdHeader && <div className="top">{h.en}{h.ar && <> - <span className="ar">{h.ar}</span></>}</div>}
            {/* eslint-disable-next-line @next/next/no-img-element -- print page: the logo is on any host */}
            {logo && <img src={logo} alt="" style={{ display: "block", margin: "0 auto 4px", maxHeight: 56, maxWidth: "60%", objectFit: "contain" }} />}
            {n.ar && <div className="c b ar" style={{ fontSize: "1.3em" }}>{n.ar}</div>}
            <div className="c b" style={{ fontSize: "1.2em" }}>{n.en}</div>
            {sl.branch && <F s={s} k="seller.branch"><div className="c">{sl.branch}</div></F>}
            {sl.address && <F s={s} k="seller.address"><div className="c small" dir="auto">{sl.address}</div></F>}
            {s.header.lines.length > 0 && <F s={s} k="seller.lines">{s.header.lines.map((l, i) => <div key={i} className="c small" dir="auto">{l}</div>)}</F>}
            {(sl.phone || sl.email) && <F s={s} k="seller.contact"><div className="c small num">{[sl.phone, sl.email].filter(Boolean).join(" · ")}</div></F>}
            {stdHeader && <div className="ids">{ids}</div>}
          </>),
          // VAT and CR no. sit with the heading: ZATCA, they print even under the company's own header
          title: stdHeader ? null : (<>
            <div className="rows" style={{ marginTop: 5 }}>
              <Row s={s} en="VAT No." ar={AR.vat} value={sl.taxNumber || "—"} num />
              {sl.crn && <Row s={s} en="CR No." ar={AR.crn} value={sl.crn} k="seller.crNo" num />}
            </div>
            <div className="band">{h.en}{h.ar && <span className="ar">{h.ar}</span>}</div>
          </>),
          details: (
            <div className="rows">
              <Row s={s} en={label(s, "number", numberLabelOf(doc.kind))} ar={AR.number} value={doc.number} num />
              <Row s={s} en={label(s, "date", "Date")} ar="التاريخ" value={<><span className="nw">{f.day(doc.date)}</span> <span className="nw">{f.time(doc.date)}</span></>} num />
              {doc.preparedBy && <Row s={s} en="Cashier" ar={AR.cashier} value={doc.preparedBy} k="details.preparedBy" />}
              {fieldShown(s, "meta.refs") && doc.refs.map((r) => <Row key={r.label} s={s} en={r.label} ar={r.labelAr ?? ""} value={r.value} />)}
              {c && fieldShown(s, "details.customer") && (<>
                <Row s={s} en="Customer" ar="العميل" value={[c.name, c.company].filter(Boolean).join(" · ")} k="details.customer" />
                {/* a phone row only when the bill has one */}
                {c.phone && <Row s={s} en="Phone" ar="الجوال" value={c.phone} k="party.phone" num />}
                {c.taxNumber && <Row s={s} en="VAT No." ar={AR.vat} value={c.taxNumber} num />}
              </>)}
            </div>
          ),
          token: doc.tokenNo ? <div className="c b" style={{ fontSize: 20, padding: "4px 0" }}>TOKEN #{doc.tokenNo}</div> : null,
          items: (<>
            <hr className="solid" />
            <Lines doc={doc} s={s} />
            {rate != null && rate > 0 && <div className="small c" style={{ marginTop: 2 }}>Prices include VAT {rate}%<div className="ar">الأسعار شاملة ضريبة القيمة المضافة</div></div>}
          </>),
          totals: (<>
            <div className="tot">
              {rest.map((r, i) => {
                const l = totalLabel(r);
                return <div key={i} style={{ display: "contents" }}><div><FieldSlot k={r.k} inline>{l.en}</FieldSlot>{l.ar && <span className="ar">{l.ar}</span>}</div><div className="r b num">{r.value}</div></div>;
              })}
            </div>
            {grand && (
              <div className="grand">
                <div>{label(s, "grand", "Total incl. VAT")}<span className="ar">{AR.grand}</span></div>
                <div className="val num">{grand.value}</div>
              </div>
            )}
          </>),
          payments: s.totals.showPaidAndDue && (doc.payments.length > 0 || Number(doc.totals.due) > 0.005) ? (<>
            <hr />
            <div className="tot" style={{ marginTop: 0 }}>
              {doc.payments.map((p, i) => <div key={i} style={{ display: "contents" }}><div>{p.method}</div><div className="r num">{f.money(p.amount)}</div></div>)}
              {Number(doc.totals.due) > 0.005 && doc.status !== "cancelled" && fieldShown(s, "totals.due") && (
                <div style={{ display: "contents" }}><div className="b"><FieldSlot k="totals.due" inline>Balance due</FieldSlot><span className="ar">{AR.due_amount}</span></div><div className="r b num">{f.money(doc.totals.due)}</div></div>
              )}
            </div>
          </>) : null,
          notes: doc.repairNote || doc.loyalty ? <><hr />{doc.repairNote && <div className="c b">{doc.repairNote}</div>}<LoyaltyLine doc={doc} /></> : null,
          qr: (<>
            <ThermalQr doc={doc} s={sq} />
            {doc.qr?.kind === "zatca" && s.qr.kind !== "none" && <div className="c small">ZATCA e-invoice QR · <span className="ar">رمز الفاتورة الإلكترونية</span></div>}
          </>),
          footer: (<>
            <hr />
            {customFooter(doc, s) ?? (
              s.footer.text || doc.footer
                ? <div className="c" style={{ whiteSpace: "pre-wrap" }} dir="auto">{s.footer.text || doc.footer}</div>
                : <div className="c b">Thank you for your visit<div className="ar">شكراً لزيارتكم</div></div>
            )}
          </>),
        }} />
      </div>
    </ThermalSheet>
  );
}

/** Item · Qty · Price · Total with the Arabic under each heading, in the company's column order (Price may be hidden). */
function Lines({ doc, s }: { doc: PrintDoc; s: TemplateSettings }) {
  const f = printFormat(doc.locale, s.dateFormat);
  const small = { fontSize: "0.85em" } as const;
  const cols = orderColumns(["item", "qty", "rate", "amount"] as const, s);
  const w = s.layout.widths;
  const head = {
    item: <ColumnHead key="item" k="item" className="l" width={w.item}>Item<span className="ar">{AR.item}</span></ColumnHead>,
    qty: <ColumnHead key="qty" k="qty" className="q" width={w.qty}>Qty<span className="ar">{AR.qty}</span></ColumnHead>,
    rate: <ColumnHead key="rate" k="rate" className="r" width={w.rate}>Price<span className="ar">السعر</span></ColumnHead>,
    amount: <ColumnHead key="amount" k="amount" className="r" width={w.amount}>Total<span className="ar">{AR.total}</span></ColumnHead>,
  };
  return (
    <table className="it"><thead><tr>{cols.map((k) => head[k])}</tr></thead><tbody>
      {doc.lines.map((r) => (
        <tr key={r.id}>
          {cols.map((k) => k === "item" ? (
            <td key={k} style={w.item ? undefined : { width: "46%" }}>
              {r.name}
              {r.nameAr && <div className="ar" dir="rtl" lang="ar" style={{ textAlign: "right" }}>{r.nameAr}</div>}
              {s.columns.category && r.category && <div style={small}>{r.category}</div>}
              {s.columns.discount && r.discInc && <div style={small}>{lineDiscountText(r.discInc, true)}</div>}
              {r.note && <div style={{ ...small, whiteSpace: "pre-wrap" }}>{r.note}</div>}
              {r.usedNote && <div style={small}>{r.usedNote}</div>}
              {s.columns.serial && r.serials && <div style={{ ...small, wordBreak: "break-all" }}>{r.serials}</div>}
            </td>
          ) : <td key={k} className={`num ${k === "qty" ? "q" : "r"}`}>{k === "qty" ? `${f.q(r.qty)}${r.unit && r.unit !== "pcs" ? ` ${r.unit}` : ""}` : k === "rate" ? r.rateInc : r.amount}</td>)}
        </tr>
      ))}
    </tbody></table>
  );
}
