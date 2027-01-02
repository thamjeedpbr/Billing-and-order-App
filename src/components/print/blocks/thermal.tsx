/**
 * Thermal (80 / 58 mm) blocks (docs/33 §2): the receipt sheet, item rows, totals, QR bottom-centre, footer.
 * Same contract as the A4 blocks: a PrintDoc + the template's settings, no maths.
 */
import type { PrintDoc } from "@/lib/print/doc";
import { LoyaltyWords } from "./loyalty";
import type { PrintFormat } from "@/lib/print/format";
import { fieldShown, orderColumns, type TemplateSettings } from "@/lib/print/settings";
import { scopedCss } from "@/lib/print/html";
import { ReceiptAutoPrint } from "@/components/print/auto-print";
import { ColumnHead, FieldSlot } from "@/components/print/arrange";
import { FONTS } from "./a4";
import { QR_MM, customHtml, lineDiscountText, qrOf } from "./common";

/**
 * Print darkness (Settings › Print templates › Style). The printer's own heat is set in its driver; this is the other
 * half: heavier text, and on "extra" an outline too, which also thickens Arabic fonts that only have two weights.
 * Receipt text is always #000: a thermal head prints grey as scattered dots.
 */
const INK: Record<TemplateSettings["style"]["darkness"], string> = {
  normal: "",
  dark: ".receipt { font-weight: 600 } .receipt .b, .receipt b { font-weight: 800 }",
  extra: ".receipt { font-weight: 700; -webkit-text-stroke: .3px currentColor } .receipt .b, .receipt b { font-weight: 800 }",
};

export const thermalCss = (s: TemplateSettings) => `.receipt { font-family: ${FONTS[s.style.font]}; } .receipt .html img { max-width: 100%; } @media print { @page { size: ${s.style.width}mm auto; margin: ${s.style.width === 58 ? 2 : 3}mm; } body { background: #fff; } .no-print { display: none } } .receipt table { width: 100%; border-collapse: collapse } .receipt td { padding: 1px 0; vertical-align: top } .r { text-align: right } .c { text-align: center } .b { font-weight: 700 } hr { border: 0; border-top: 1px dashed #000; margin: 4px 0 } .receipt .ar { direction: rtl; font-family: "Quikpair Currency", "Noto Naskh Arabic", "Geeza Pro", Arial, sans-serif } .receipt .bx { border: 1px solid #000; padding: 2px 4px; margin-top: -1px } ${INK[s.style.darkness]}
${scopedCss(s.style.css)}`;

/** "CANCELLED" across the receipt, top and bottom (thermal paper prints no grey watermark); Arabic too unless English-only. */
function CancelledBanner({ s }: { s: TemplateSettings }) {
  return <div className="c b" style={{ border: "2px solid #000", padding: "3px 0", margin: "4px 0", fontSize: 16, letterSpacing: 2 }}>*** CANCELLED ***{s.style.language !== "en" && <div className="ar" style={{ letterSpacing: 0 }}>ملغاة</div>}</div>;
}

export function ThermalSheet({ s, autoClose, status, children }: { s: TemplateSettings; autoClose?: boolean; status?: PrintDoc["status"]; children: React.ReactNode }) {
  const w = s.style.width === 58 ? "52mm" : "72mm";
  const size = (s.style.width === 58 ? 10.5 : 12) + { compact: -1, normal: 0, large: 1.5 }[s.style.density];
  return (
    <div className="tpl">
      <div className="receipt mx-auto bg-white p-3 leading-tight text-black" style={{ width: w, fontSize: size }}>
        <style>{thermalCss(s)}</style>
        {status === "cancelled" && <CancelledBanner s={s} />}
        {children}
        {status === "cancelled" && <CancelledBanner s={s} />}
        <ReceiptAutoPrint autoClose={autoClose} />
      </div>
    </div>
  );
}

/** A receipt row (label · value) the company may take off: `k` from FIELD_LABEL; `need` = always printed. */
export function TRow({ s, k, need = false, label, value, className, style }: { s: TemplateSettings; k?: string; need?: boolean; label: React.ReactNode; value: React.ReactNode; className?: string; style?: React.CSSProperties }) {
  if (k && !fieldShown(s, k, need)) return null;
  return <tr><td className={className} style={style}><FieldSlot k={k} fixed={need} inline>{label}</FieldSlot></td><td className={`r ${className ?? ""}`} style={style}>{value}</td></tr>;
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

/** Item · Qty · Rate · Amt in the company's column order (Rate may be hidden; the rest always print). */
export function ThermalLines({ doc, s }: { doc: PrintDoc; s: TemplateSettings }) {
  const small = { fontSize: "0.85em" } as const;
  const cols = orderColumns(["item", "qty", "rate", "amount"] as const, s);
  const w = s.layout.widths;
  const head = {
    item: <ColumnHead as="td" key="item" k="item" className="b" width={w.item}>Item</ColumnHead>, qty: <ColumnHead as="td" key="qty" k="qty" className="r b" width={w.qty}>Qty</ColumnHead>,
    rate: <ColumnHead as="td" key="rate" k="rate" className="r b" width={w.rate}>Rate</ColumnHead>, amount: <ColumnHead as="td" key="amount" k="amount" className="r b" width={w.amount}>Amt</ColumnHead>,
  };
  return (
    <table><thead><tr>{cols.map((k) => head[k])}</tr></thead><tbody>
      {doc.lines.map((r) => (
        <tr key={r.id}>
          {cols.map((k) => k === "item" ? (
            <td key={k} style={w.item ? undefined : { width: "44%" }}>
              {r.name}
              {r.nameAr && <div dir="rtl" lang="ar">{r.nameAr}</div>}
              {s.columns.category && r.category && <div style={small}>{r.category}</div>}
              {s.columns.hsn && doc.tax.india && r.hsn && <div style={small}>HSN {r.hsn} · {r.taxRate}%</div>}
              {s.columns.discount && r.discInc && <div style={small}>{lineDiscountText(r.discInc)}</div>}
              {r.note && <div style={{ ...small, whiteSpace: "pre-wrap" }}>{r.note}</div>}
              {r.usedNote && <div style={small}>{r.usedNote}</div>}
              {s.columns.serial && r.serials && <div style={{ ...small, wordBreak: "break-all" }}>{r.serials}</div>}
            </td>
          ) : <td key={k} className="r">{k === "qty" ? `${r.qty}${r.unit ? ` ${r.unit}` : ""}` : k === "rate" ? r.rateInc : r.amount}</td>)}
        </tr>
      ))}
    </tbody></table>
  );
}

/** The company's HTML header or footer on the receipt, cleaned and filled in. */
export function ThermalHtml({ doc, s, which }: { doc: PrintDoc; s: TemplateSettings; which: "header" | "footer" }) {
  const html = customHtml(doc, s, which);
  return html ? <div className="html" dangerouslySetInnerHTML={{ __html: html }} /> : null;
}

/** The company's footer HTML, or null when it has none. */
export const customFooter = (doc: PrintDoc, s: TemplateSettings) => (customHtml(doc, s, "footer") ? <ThermalHtml doc={doc} s={s} which="footer" /> : null);

/** The receipt's last lines: the company's footer HTML, else the footer text. */
export function ThermalFooter({ doc, s }: { doc: PrintDoc; s: TemplateSettings }) {
  return customHtml(doc, s, "footer") ? <ThermalHtml doc={doc} s={s} which="footer" /> : <div className="c" style={{ whiteSpace: "pre-wrap" }}>{footerText(doc, s)}</div>;
}

/** The last total on a price-group bill: what the customer saved against normal prices. */
export function YouSaved({ doc, f }: { doc: PrintDoc; f: PrintFormat }) {
  if (!(Number(doc.totals.saved) > 0.004) || doc.status === "cancelled") return null;
  return <div className="c b" style={{ fontSize: 14, marginTop: 3 }}>You saved {f.money(doc.totals.saved!)}</div>;
}

export function ThermalPayments({ doc, f, s }: { doc: PrintDoc; f: PrintFormat; s: TemplateSettings }) {
  const pts = <LoyaltyLine doc={doc} />;
  if (!s.totals.showPaidAndDue) return pts;
  return (
    <>
      <table><tbody>
        {doc.payments.map((p, i) => <tr key={i}><td>{p.method}</td><td className="r">{f.money(p.amount)}</td></tr>)}
        {Number(doc.totals.due) > 0.005 && fieldShown(s, "totals.due") && <tr><td className="b"><FieldSlot k="totals.due" inline>Balance due</FieldSlot></td><td className="r b">{f.money(doc.totals.due)}</td></tr>}
      </tbody></table>
      {pts}
    </>
  );
}

/** modules/loyalty.md §10: the points used and earned, under the payments (Settings › Loyalty › Print points on the bill). */
export function LoyaltyLine({ doc }: { doc: PrintDoc }) {
  if (!doc.loyalty) return null;
  return <div className="c" style={{ marginTop: 4 }}><LoyaltyWords loyalty={doc.loyalty} /></div>;
}
