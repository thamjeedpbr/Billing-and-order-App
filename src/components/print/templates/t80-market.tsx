/**
 * `t80.market-*` — the supermarket receipt on 80 / 58 mm (docs/34): shop header with tax and licence numbers, a
 * ruled TAX INVOICE heading, Inv no. / date / time, numbered lines (name, then code · qty unit × price · tax % ·
 * amount, then HSN), net amount / discount / round off, a big invoice total with words, payments side by side, a
 * tax table by rate (India: CGST + SGST or IGST; Saudi Arabia / UAE: VAT), served by · items · qty, terms, QR and
 * the thank-you. One layout for India, Saudi Arabia and the UAE: the tax words come from the document's country.
 * The price column's name is the company's ("MRP" unless it set "JRP", "Price"…: Labels › Rate).
 */
import { printFormat } from "@/lib/print/format";
import type { PrintDoc } from "@/lib/print/doc";
import { AR, heading, label, lineDiscountText, numberLabelOf, sellerNames, wordsOf } from "@/components/print/blocks/common";
import { F, Sections } from "@/components/print/blocks/a4";
import { FieldSlot } from "@/components/print/arrange";
import { fieldShown, type TemplateSettings } from "@/lib/print/settings";
import { LoyaltyLine, ThermalFooter, ThermalHtml, ThermalQr, ThermalSheet, YouSaved } from "@/components/print/blocks/thermal";
import { ARABIC_COUNTRIES } from "@/lib/tax-system";
import type { TemplateProps } from "./page";

export const T80_MARKET_SECTIONS = ["header", "title", "details", "token", "items", "totals", "words", "payments", "taxes", "summary", "notes", "terms", "qr", "footer"] as const;
/** India: the heading (tax invoice / bill of supply) always prints */
export const T80_MARKET_IN_REQUIRED = ["title"] as const;
/** ZATCA: heading, VAT no. / number / date and the QR always print */
export const T80_MARKET_SA_REQUIRED = ["title", "details", "qr"] as const;
/** FTA: "Tax Invoice", the supplier's TRN, number and date */
export const T80_MARKET_AE_REQUIRED = ["title", "details"] as const;

const CSS = `
  .mk .num { font-variant-numeric: tabular-nums; direction: ltr; unicode-bidi: isolate; }
  .mk hr.solid { border-top: 1.5px solid #000; }
  .mk .ttl { text-align: center; font-weight: 800; font-size: 1.15em; letter-spacing: 1px; border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; padding: 2px 0; margin-top: 4px; }
  .mk .ttl .ar { display: block; letter-spacing: 0; font-size: .9em; }
  .mk .kv { display: flex; justify-content: space-between; gap: 6px; }
  .mk .kv > :last-child { text-align: right; white-space: nowrap; }
  .mk .kv .ar { font-size: .85em; }
  .mk .sm { font-size: .86em; }
  .mk table.it td { padding: 0; }
  .mk table.it thead td { white-space: nowrap; font-weight: 700; border-bottom: 1px solid #000; padding-bottom: 2px; vertical-align: bottom; }
  .mk table.it thead .ar { display: block; font-weight: 600; font-size: .85em; }
  .mk table.it .sl { width: 4.5mm; }
  .mk table.it td.r { padding-left: 6px; white-space: nowrap; }
  .mk table.it tr.nm td { padding-top: 3px; }
  .mk table.it tr.end td { border-bottom: 1px dotted #000; padding-bottom: 2px; }
  .mk .grand { display: flex; justify-content: space-between; align-items: baseline; font-weight: 800; font-size: 1.35em; margin-top: 3px; }
  .mk .grand .ar { display: block; font-size: .65em; font-weight: 600; }
  .mk .pay { display: flex; text-align: center; }
  .mk .pay > div { flex: 1; border-left: 1px solid #000; padding: 0 2px; }
  .mk .pay > div:first-child { border-left: 0; }
  .mk table.tx td { text-align: right; padding: 0 0 0 2px; }
  .mk table.tx td:first-child { text-align: left; padding: 0; }
  .mk table.tx thead td { font-weight: 700; border-bottom: 1px solid #000; }
  .mk table.tx tr.tot td { font-weight: 700; border-top: 1px solid #000; }
  .mk .strip { display: flex; text-align: center; }
  .mk .strip > div { flex: 1; border-left: 1px solid #000; }
  .mk .strip > div:first-child { border-left: 0; }
`;

/** English, then the Arabic under it on a bilingual receipt. */
function Bi({ en, ar, bi }: { en: React.ReactNode; ar?: string | null; bi: boolean }) {
  return <>{en}{bi && ar && <span className="ar" style={{ display: "block" }}>{ar}</span>}</>;
}

/** A label · value row of the totals the company may take off (`k`), or that always prints. */
function Row({ s, k, en, ar, bi, value, b }: { s: TemplateSettings; k?: string; en: string; ar?: string; bi: boolean; value: string; b?: boolean }) {
  if (k && !fieldShown(s, k)) return null;
  return <div className={`kv ${b ? "b" : ""}`}><span><FieldSlot k={k} inline>{en}</FieldSlot>{bi && ar && <span className="ar"> {ar}</span>}</span><span className="num">{value}</span></div>;
}

export function T80Market({ doc, s, autoClose }: TemplateProps) {
  const f = printFormat(doc.locale, s.dateFormat);
  const sl = doc.seller;
  const t = doc.totals;
  // Arabic beside the English: always on a Saudi tax document (ZATCA); else a bilingual template in an Arabic-speaking
  // country (an Indian shop that picks the Saudi layout gets it in English only)
  const bi = doc.tax.zatca || (s.style.language !== "en" && ARABIC_COUNTRIES.has(doc.tax.country));
  const sl2 = { ...s, style: { ...s.style, language: bi ? ("bilingual" as const) : ("en" as const) } };
  const h = heading(doc, sl2);
  const n = sellerNames(doc, sl2);
  const india = doc.tax.india;
  const igst = india && !!doc.interState;
  const tx = doc.tax.tax; // "GST" / "VAT"
  const c = doc.customer;
  const logo = s.header.mode === "logo" ? s.header.logoUrl || sl.logoUrl : null;
  const words = wordsOf(doc, s);
  const rates = doc.rateSummary ?? [];
  const noPrices = !!doc.flags.noPrices;
  return (
    <ThermalSheet s={s} autoClose={autoClose} status={doc.status}>
      <style>{CSS}</style>
      <div className="mk">
        <Sections s={s} order={T80_MARKET_SECTIONS} required={doc.tax.zatca ? T80_MARKET_SA_REQUIRED : doc.tax.uae ? T80_MARKET_AE_REQUIRED : T80_MARKET_IN_REQUIRED} parts={{
          header: s.header.mode === "html" && s.header.html ? <ThermalHtml doc={doc} s={s} which="header" /> : (<>
            {/* eslint-disable-next-line @next/next/no-img-element -- print page: the logo is on any host */}
            {logo && <img src={logo} alt="" style={{ display: "block", margin: "0 auto 3px", maxHeight: 50, maxWidth: "55%", objectFit: "contain" }} />}
            <div className="c b" style={{ fontSize: "1.25em", textTransform: "uppercase" }}>{n.en}</div>
            {n.ar && <div className="c b ar" style={{ fontSize: "1.15em" }}>{n.ar}</div>}
            {sl.branch && <F s={s} k="seller.branch"><div className="c">{sl.branch}</div></F>}
            {sl.address && <F s={s} k="seller.address"><div className="c" dir="auto">{sl.address}</div></F>}
            {(sl.phone || sl.email) && <F s={s} k="seller.contact">{sl.phone && <div className="c num">Tel: {sl.phone}</div>}{sl.email && <div className="c">{sl.email}</div>}</F>}
            {s.header.lines.length > 0 && <F s={s} k="seller.lines">{s.header.lines.map((l, i) => <div key={i} className="c" dir="auto">{l}</div>)}</F>}
            {sl.taxNumber && <F s={s} k="seller.taxNo" need={doc.tax.zatca || doc.tax.uae}><div className="c b num">{sl.taxLabel || doc.tax.number}: {sl.taxNumber}{bi && doc.tax.system === "vat" && <span className="ar"> {AR.vat}</span>}</div></F>}
            {sl.crn && <F s={s} k="seller.crNo"><div className="c num">CR No.: {sl.crn}{bi && <span className="ar"> {AR.crn}</span>}</div></F>}
            {sl.otherId && <F s={s} k="seller.crNo"><div className="c num">{sl.otherIdLabel}: {sl.otherId}</div></F>}
          </>),
          title: <div className="ttl">{h.en.toUpperCase()}{h.ar && <span className="ar">{h.ar}</span>}</div>,
          details: (<div style={{ marginTop: 3 }}>
            <div className="kv"><span>{label(s, "number", doc.kind === "pos_bill" || doc.kind === "sale_invoice" ? "Inv No" : numberLabelOf(doc.kind))}{bi && <span className="ar"> {AR.number}</span>}</span><b className="num">{doc.number}</b></div>
            <div className="kv"><span>{label(s, "date", "Date")}{bi && <span className="ar"> التاريخ</span>}</span><span className="num">{f.day(doc.date)}  {f.time(doc.date)}</span></div>
            {fieldShown(s, "meta.refs") && doc.refs.map((r) => <div key={r.label} className="kv"><span>{r.label}</span><span className="num">{r.value}</span></div>)}
            {c && fieldShown(s, "details.customer") && <div><FieldSlot k="details.customer" inline>Party</FieldSlot>: <b>{[c.name, c.company].filter(Boolean).join(" · ")}</b>{bi && <span className="ar"> العميل</span>}</div>}
            {c?.phone && fieldShown(s, "party.phone") && <div className="num">Ph: {c.phone}</div>}
            {c?.taxNumber && fieldShown(s, "party.taxNo", doc.tax.zatca && doc.saudiKind === "standard") && <div className="num">{c.taxLabel || doc.tax.number}: {c.taxNumber}</div>}
            {doc.placeOfSupply && fieldShown(s, "meta.placeOfSupply") && <div>Place of supply: {doc.placeOfSupply}</div>}
          </div>),
          token: doc.tokenNo ? <><hr /><div className="c b" style={{ fontSize: 20 }}>TOKEN #{doc.tokenNo}</div></> : null,
          items: (<>
            <hr className="solid" />
            <Lines doc={doc} s={s} bi={bi} />
          </>),
          totals: noPrices ? null : (<div style={{ marginTop: 3 }}>
            <Row s={s} k="totals.subtotal" en="Net Amount" ar="الصافي" bi={bi} value={f.n2(t.subtotal)} b />
            <Row s={s} k="totals.discount" en={t.discountLabel || "Discount"} ar={AR.discount} bi={bi} value={f.n2(t.discount)} />
            {Number(t.shipping) > 0 && <Row s={s} k="totals.shipping" en="Delivery" ar="التوصيل" bi={bi} value={f.n2(t.shipping)} />}
            {t.otherCharges.map((o, i) => <Row key={i} s={s} en={o.label} bi={bi} value={f.n2(o.amount)} />)}
            <Row s={s} k="totals.roundOff" en="Round Off" ar="التقريب" bi={bi} value={f.n2(t.roundOff)} />
            <hr className="solid" />
            <div className="grand"><span>{label(s, "grand", "Invoice Total")}{bi && <span className="ar">{AR.grand}</span>}</span><span className="num">{f.money(t.grand)}</span></div>
            <YouSaved doc={doc} f={f} />
          </div>),
          words: noPrices || (!words.en && !words.ar) ? null : (<div className="sm" style={{ marginTop: 2 }}>
            {words.en && <div>{words.en}</div>}
            {words.ar && <div className="ar" dir="rtl">{words.ar}</div>}
          </div>),
          payments: noPrices || !s.totals.showPaidAndDue || (doc.payments.length === 0 && Number(t.due) <= 0.005) ? null : (<>
            <hr />
            <div className="pay">
              {doc.payments.map((p, i) => <div key={i}><div className="b" style={{ textTransform: "uppercase" }}>{p.method}</div><div className="num">{f.n2(p.amount)}</div></div>)}
              {Number(t.due) > 0.005 && doc.status !== "cancelled" && fieldShown(s, "totals.due") && <div><div className="b"><FieldSlot k="totals.due" inline>DUE</FieldSlot>{bi && <span className="ar" style={{ display: "block" }}>{AR.due_amount}</span>}</div><div className="num b">{f.n2(t.due)}</div></div>}
            </div>
          </>),
          taxes: noPrices || !doc.flags.showTax || rates.length === 0 || !fieldShown(s, "totals.taxSummary") ? null : (<>
            <hr />
            <table className="tx num"><thead><tr>
              <td><Bi en={`${tx}%`} ar="النسبة" bi={bi} /></td><td><Bi en="Taxable" ar="الخاضع" bi={bi} /></td>
              {india ? (igst ? <td>IGST</td> : <><td>CGST</td><td>SGST</td></>) : null}
              <td><Bi en={`Total ${tx}`} ar="الضريبة" bi={bi} /></td>
            </tr></thead><tbody>
              {rates.map((r) => (
                <tr key={r.rate}><td>{r.rate}%</td><td>{f.n2(r.taxable)}</td>
                  {india ? (igst ? <td>{f.n2(r.igst)}</td> : <><td>{f.n2(r.cgst)}</td><td>{f.n2(r.sgst)}</td></>) : null}
                  <td>{f.n2(r.tax)}</td></tr>
              ))}
              {rates.length > 1 && (
                <tr className="tot"><td /><td>{f.n2(t.taxableCharged)}</td>
                  {/* the GST split of the whole bill: only when no bill discount changed it */}
                  {india ? (igst ? <td>{t.afterDiscount ? "" : f.n2(t.gst?.igst)}</td> : <><td>{t.afterDiscount ? "" : f.n2(t.gst?.cgst)}</td><td>{t.afterDiscount ? "" : f.n2(t.gst?.sgst)}</td></>) : null}
                  <td>{f.n2(t.taxCharged)}</td></tr>
              )}
            </tbody></table>
            {doc.marginNote && <div className="sm" style={{ marginTop: 2 }}>{doc.marginNote}</div>}
          </>),
          summary: (<>
            <hr />
            <div className="strip sm">
              {doc.preparedBy && fieldShown(s, "details.preparedBy") && <div><div className="b"><FieldSlot k="details.preparedBy" inline>Served by</FieldSlot></div>{bi && <div className="ar">{AR.cashier}</div>}<div>{doc.preparedBy}</div></div>}
              <div><div className="b">Total Items</div>{bi && <div className="ar">عدد الأصناف</div>}<div className="num">{t.itemCount}</div></div>
              <div><div className="b">Total Qty</div>{bi && <div className="ar">{AR.qty}</div>}<div className="num">{f.q(t.qty)}</div></div>
            </div>
          </>),
          notes: doc.repairNote || doc.notes || (doc.loyalty && !noPrices) ? <><hr />{doc.repairNote && <div className="c b">{doc.repairNote}</div>}{doc.notes && <div style={{ whiteSpace: "pre-wrap" }} dir="auto">{doc.notes}</div>}{!noPrices && <LoyaltyLine doc={doc} />}</> : null,
          terms: s.footer.terms ? (<>
            <hr />
            <div className="b" style={{ textDecoration: "underline" }}>Terms &amp; Conditions{bi && <span className="ar"> الشروط والأحكام</span>}</div>
            <div className="sm" style={{ whiteSpace: "pre-wrap" }} dir="auto">{s.footer.terms}</div>
          </>) : null,
          qr: (<>
            <ThermalQr doc={doc} s={s} />
            {doc.qr?.kind === "zatca" && s.qr.kind !== "none" && <div className="c sm">ZATCA e-invoice QR · <span className="ar">رمز الفاتورة الإلكترونية</span></div>}
          </>),
          footer: (<>
            <hr />
            <div className="b"><ThermalFooter doc={doc} s={s} /></div>
            {bi && !s.footer.text && !doc.footer && !s.footer.html && <div className="c ar">شكراً لتسوقكم معنا</div>}
          </>),
        }} />
      </div>
    </ThermalSheet>
  );
}

/** Numbered lines: the name, then code · qty unit × price · tax % · amount, then HSN, note and serials. */
function Lines({ doc, s, bi }: { doc: PrintDoc; s: TemplateSettings; bi: boolean }) {
  const f = printFormat(doc.locale, s.dateFormat);
  const noPrices = !!doc.flags.noPrices;
  const priceName = label(s, "rate", "MRP");
  return (
    <table className="it"><thead><tr>
      <td className="sl">#</td>
      <td><Bi en="Description" ar={AR.item} bi={bi} />{!noPrices && <span style={{ display: "block", fontWeight: 600, whiteSpace: "nowrap" }}>Qty × {priceName}</span>}</td>
      {!noPrices && <td className="r"><Bi en={`${doc.tax.tax}%`} ar="الضريبة" bi={bi} /></td>}
      <td className="r"><Bi en={noPrices ? "Qty" : "Amount"} ar={noPrices ? AR.qty : AR.total} bi={bi} /></td>
    </tr></thead><tbody>
      {doc.lines.map((r, i) => {
        const subs = [
          s.columns.hsn && doc.tax.india && r.hsn ? `HSN: ${r.hsn}` : null,
          s.columns.discount && r.discInc ? lineDiscountText(r.discInc, bi) : null,
          r.note, r.usedNote, s.columns.serial ? r.serials : null,
        ].filter(Boolean) as string[];
        const unit = r.unit ? ` ${r.unit.toUpperCase()}` : "";
        return [
          <tr key={`${r.id}n`} className="nm"><td className="sl b">{i + 1}</td><td colSpan={noPrices ? 2 : 3} className="b" style={{ textTransform: "uppercase" }}>{r.name}{r.nameAr && <div className="ar" dir="rtl" style={{ textTransform: "none" }}>{r.nameAr}</div>}{s.columns.category && r.category && <div className="sm" style={{ textTransform: "none", fontWeight: 400 }}>{r.category}</div>}</td></tr>,
          <tr key={`${r.id}q`} className={subs.length ? undefined : "end"}>
            <td />
            {noPrices
              ? <><td className="num">{s.columns.sku && r.sku ? r.sku : ""}</td><td className="r b num">{f.q(r.qty)}{unit}</td></>
              : <>
                <td className="num">{s.columns.sku && r.sku && <span style={{ marginRight: 6 }}>{r.sku}</span>}<b>{f.q(r.qty)}</b>{unit} × {f.n2(r.rateInc)}</td>
                <td className="r num">{r.margin ? "—" : `${r.taxRate}%`}</td>
                <td className="r b num">{f.n2(r.amount)}</td>
              </>}
          </tr>,
          subs.length ? <tr key={`${r.id}s`} className="end"><td /><td colSpan={noPrices ? 2 : 3} className="sm" style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{subs.join(" · ")}</td></tr> : null,
        ];
      })}
    </tbody></table>
  );
}
