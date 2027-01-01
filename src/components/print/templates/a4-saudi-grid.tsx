/**
 * `a4.saudi-grid` / `a4.saudi-grid-ar` — Saudi Arabia, the plain ruled e-invoice (docs/33 §2): black and grey, header
 * over a black rule, heading in the middle, details and Seller | Buyer in grey-labelled grids, unit price · discount ·
 * taxable · VAT % · VAT · total per line, payments beside the totals, and at the foot of the page one box with the
 * bank account, the ZATCA QR and the address. One layout, two languages: English with Arabic, or Arabic alone (right
 * to left) — `style.language`, locked per template (templates/index.ts).
 */
import type { ReactNode } from "react";
import type { PrintDoc } from "@/lib/print/doc";
import { printFormat, type PrintFormat } from "@/lib/print/format";
import type { TemplateSettings } from "@/lib/print/settings";
import { fieldShown } from "@/lib/print/settings";
import { ColumnTable, F, FooterBlock, NotesBlock, Sections, totalRows, wideHeader, type Col, type TotalRow } from "@/components/print/blocks/a4";
import { FieldSlot } from "@/components/print/arrange";
import { AR, QR_MM, heading, label, numberLabelOf, qrOf, sellerNames, wordsOf } from "@/components/print/blocks/common";
import { A4Sheet, type TemplateProps } from "./page";
import { SaudiHeader, ZATCA_TOTALS } from "./a4-saudi";

const css = (margin: number) => `
  .zg { display: flex; flex-direction: column; gap: 8px; min-height: calc(297mm - ${2 * margin + 2}mm); }
  .zg .bx td { border: 1px solid var(--line-soft); padding: 5px 7px; vertical-align: top; }
  .zg .gr, .zg .gr td { background: var(--head); font-weight: 700; }
  .zg[dir=ltr] .bx .ar { text-align: left; }
  .zg .gitems th { background: var(--head); border: 1px solid var(--line); padding: 5px 4px; font-size: .85em; font-weight: 700; text-align: center; vertical-align: top; line-height: 1.35; }
  .zg .gitems td { border: 1px solid var(--line); padding: 3px 5px; font-size: .92em; vertical-align: top; }
  .zg .gitems tr { break-inside: avoid; }
  .zg .gitems thead { display: table-header-group; }
  .zg .tt td { border: 1px solid var(--line); padding: 5px 7px; }
  .zg .tt .grand td { background: var(--head); font-weight: 700; font-size: 1.13em; border-top: 2px solid var(--accent); }
  .zg .tot { width: 56%; margin-inline-start: auto; }
  .zg .sec-row .tot { width: 100%; }
  .zg .foot3 { border: 1px solid var(--accent); }
  .zg .foot3 td { width: 38%; border: 1px solid var(--accent); padding: 10px; text-align: center; vertical-align: middle; line-height: 1.6; }
  .zg .foot3 td.q { width: 24%; }
  .zg > .bottom, .zg > :has(> .bottom) { margin-top: auto; }
  .a4 .zg[dir=rtl] .r { text-align: left !important; }
  @media print {
    .a4 { -webkit-box-decoration-break: clone; box-decoration-break: clone; }
    .zg .gr, .zg .gr td, .zg .gitems th, .zg .tt .grand td { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
`;

/** Words only this layout prints; the rest come from `AR`. */
const GRID_AR = {
  noteNo: "رقم الإشعار", quoteNo: "رقم عرض السعر", issued: "تاريخ ووقت الإصدار", uuid: "المعرف الفريد", description: "البيان", vatPct: "الضريبة",
  priceIncl: "سعر الوحدة شامل الضريبة", walkIn: "عميل نقدي", payments: "تفاصيل الدفع", due: "المبلغ المستحق", taxable: "الإجمالي الخاضع للضريبة",
  bank: "بيانات الحساب البنكي", customerSign: "توقيع العميل", sign: "المفوض بالتوقيع", terms: "الشروط والأحكام",
  auto: "فاتورة إلكترونية صادرة من النظام ولا تتطلب توقيعًا", marginGoods: "سلع مستعملة (هامش الربح)",
} as const;
const FIELD_AR: Record<string, string> = { "totals.itemsTotal": "مجموع الأصناف", "totals.shipping": "الشحن", "totals.roundOff": "التقريب" };

/** amount in words, notes and terms under the totals; the bank · QR · address box closes the page */
export const A4_SAUDI_GRID_SECTIONS = ["header", "title", "details", "party", "items", "payments", "totals", "words", "notes", "terms", "qr", "signature", "footer"] as const;
export const A4_SAUDI_GRID_REQUIRED = ["title", "details", "party", "totals", "qr"] as const;

/** Latin numbers, dates and ids keep their order inside right-to-left text. */
const Ltr = ({ children }: { children: ReactNode }) => <bdi dir="ltr">{children}</bdi>;

/** "Invoice No. / رقم الفاتورة" on one line, or the Arabic under the English (`stack`); Arabic alone on the Arabic template. */
type LabelProps = { en: string; ar?: string | null; stack?: boolean };
const BothLabel = ({ en, ar, stack }: LabelProps) => !ar ? <>{en}</> : stack ? <><div>{en}</div><div className="ar">{ar}</div></> : <>{en} / <span className="ar">{ar}</span></>;
const ArabicLabel = ({ en, ar }: LabelProps) => ar ? <span className="ar">{ar}</span> : <>{en}</>;

export function A4SaudiGrid(p: TemplateProps) {
  const { doc, s } = p;
  const arOnly = s.style.language === "ar";
  const f = printFormat(doc.locale, s.dateFormat);
  const h = heading(doc, s);
  const n = sellerNames(doc, s);
  const sl = doc.seller;
  const c = doc.customer;
  const crn = sl.crn || sl.otherId;
  const qr = qrOf(doc, s);
  const w = wordsOf(doc, s);
  const note = doc.kind === "credit_note" || doc.kind === "debit_note";
  const L = arOnly ? ArabicLabel : BothLabel;

  // ---- details: two pairs a row, the UUID on its own
  type Meta = { en: string; ar?: string | null; value: ReactNode; k?: string };
  const meta = ([
    { en: label(s, "number", numberLabelOf(doc.kind)), ar: note ? GRID_AR.noteNo : doc.kind === "quotation" ? GRID_AR.quoteNo : AR.number, value: doc.number },
    { en: label(s, "date", "Issue date & time"), ar: GRID_AR.issued, value: f.dateTime(doc.date) },
    { en: "Supply date", ar: AR.supplyDate, value: f.day(doc.date), k: "meta.supplyDate" },
    doc.dueDate && { en: label(s, "due", "Due date"), ar: AR.due, value: f.day(doc.dueDate), k: "meta.due" },
    doc.reference && { en: label(s, "reference", "Reference"), ar: AR.reference, value: doc.reference, k: "meta.reference" },
    ...doc.refs.map((r) => ({ en: r.label, ar: r.labelAr, value: r.value, k: "meta.refs" })),
  ] as Array<Meta | "" | null | undefined>).filter((m): m is Meta => !!m && (!m.k || fieldShown(s, m.k)));
  const pairs: Meta[][] = [];
  meta.forEach((m, i) => (i % 2 ? pairs[pairs.length - 1]!.push(m) : pairs.push([m])));
  const metaCell = (m: Meta, span: boolean, i: number) => [
    <td key={`l${i}`} className="gr w-[22%]"><FieldSlot k={m.k}><L en={m.en} ar={m.ar} stack /></FieldSlot></td>,
    <td key={`v${i}`} className="w-[28%]" colSpan={span ? 3 : 1}><Ltr>{m.value}</Ltr></td>,
  ];

  // ---- totals: the paid and due rows go to the payments box, as amounts without the currency sign (it is in the heading)
  const rows = totalRows(doc, { ...f, money: f.n2 }, s, ZATCA_TOTALS);
  const isPay = (r: TotalRow) => r.ar === "paid" || r.ar === "due_amount";
  const payRows = rows.filter(isPay);
  const sums = rows.filter((r) => !isPay(r) && !(r.k === "totals.itemsTotal" && doc.totals.subtotal === doc.totals.grand));
  // without a bill discount the subtotal before VAT is the taxable value; with one, "Items total" and "Discount" lead to it
  const taxable = sums.find((r) => r.ar === "subtotal");
  if (taxable && Number(doc.totals.discount) === 0) sums.unshift({ label: `Subtotal (excl. ${doc.tax.tax})`, value: taxable.value });
  const sumLabel = (r: TotalRow) =>
    r.ar === "subtotal" ? { en: "Total taxable amount", ar: GRID_AR.taxable }
      : r.ar === "totalVat" ? { en: `Total ${doc.tax.tax}`, ar: AR.totalVat }
      : r.grand ? { en: label(s, "grand", `Total (incl. ${doc.tax.tax})`), ar: AR.grand }
      : r === sums[0] && !r.k && !r.ar ? { en: r.label, ar: AR.subtotal }
      : { en: r.label, ar: r.ar ? AR[r.ar] : FIELD_AR[r.k ?? ""] ?? (r.label.startsWith("Second-hand") ? GRID_AR.marginGoods : null) };
  const listed = s.totals.showPaidAndDue ? doc.payments : [];

  return (
    <A4Sheet {...p} extraCss={css(s.style.margin)}>
      <div className="zg" dir={arOnly ? "rtl" : "ltr"}>
        <Sections s={s} order={A4_SAUDI_GRID_SECTIONS} required={A4_SAUDI_GRID_REQUIRED} parts={{
          header: arOnly && !wideHeader(doc, s) ? <ArabicHeader doc={doc} s={s} /> : <div dir="ltr"><SaudiHeader doc={doc} s={s} /></div>,

          title: (
            <div className="py-1 text-center text-[1.6em] font-bold">
              {arOnly && h.ar ? <span className="ar">{h.ar}</span> : <><span className="uppercase">{h.en}</span>{h.ar && <> / <span className="ar">{h.ar}</span></>}</>}
            </div>
          ),

          details: (
            <table className="bx"><tbody>
              {pairs.map((pair, i) => <tr key={i}>{pair.map((m, j) => metaCell(m, pair.length === 1, j))}</tr>)}
              {doc.zatcaUuid && <tr>{metaCell({ en: "UUID", ar: GRID_AR.uuid, value: doc.zatcaUuid }, true, 0)}</tr>}
            </tbody></table>
          ),

          party: (
            <table className="bx"><tbody>
              <tr className="gr">
                <td className="w-1/2"><L en="Seller" ar={AR.seller} /></td>
                <td className="w-1/2"><L en={label(s, "customer", doc.partyRole === "Bill to" ? "Buyer" : doc.partyRole)} ar={AR.buyer} /></td>
              </tr>
              <tr>
                {/* ZATCA: the seller's name, address and VAT no., and a registered buyer's VAT no., always print */}
                <td>
                  <div className="font-bold">{arOnly ? n.ar ?? n.en : n.en}</div>
                  {sl.address && <div>{sl.address}</div>}
                  {sl.taxNumber && <div><L en="VAT No." ar={AR.vat} />: <b><Ltr>{sl.taxNumber}</Ltr></b></div>}
                  {crn && <F s={s} k="seller.crNo"><div><L en="C.R. No." ar={AR.crn} />: <Ltr>{crn}</Ltr></div></F>}
                </td>
                <td>
                  {c ? (<>
                    <div className="font-bold"><bdi>{c.name}</bdi></div>
                    {c.company && <F s={s} k="party.company"><div><bdi>{c.company}</bdi></div></F>}
                    {c.address && <F s={s} k="party.address"><div><bdi>{c.address}</bdi></div></F>}
                    {c.phone && <F s={s} k="party.phone"><div><L en="Phone" ar={AR.phone} />: <Ltr>{c.phone}</Ltr></div></F>}
                    {(c.taxNumber || doc.saudiKind === "standard") && <div><L en="VAT No." ar={AR.vat} />: <b><Ltr>{c.taxNumber || "—"}</Ltr></b></div>}
                  </>) : <div className="font-bold"><L en="Walk-in customer" ar={GRID_AR.walkIn} /></div>}
                </td>
              </tr>
            </tbody></table>
          ),

          items: <div><Items doc={doc} f={f} s={s} L={L} arOnly={arOnly} /></div>,

          payments: listed.length || payRows.length ? (
            <table className="tt keep"><tbody>
              <tr className="gr"><td colSpan={2}><L en="Payment details" ar={GRID_AR.payments} /></td></tr>
              {listed.map((x, i) => <tr key={i}><td>{x.method} (<Ltr>{f.day(x.date)}</Ltr>){x.reference ? ` · ${x.reference}` : ""}</td><td className="r whitespace-nowrap">{f.n2(x.amount)}</td></tr>)}
              {payRows.map((r) => <tr key={r.label} className={r.due ? "font-bold" : ""}><td><FieldSlot k={r.k} inline><L en={r.label} ar={r.due ? GRID_AR.due : AR.paid} /></FieldSlot></td><td className="r whitespace-nowrap">{r.value}</td></tr>)}
            </tbody></table>
          ) : null,

          totals: (
            <table className="tt tot keep"><tbody>
              <tr className="gr"><td colSpan={2}><L en={`Totals in ${doc.locale.currency}`} ar={`الإجمالي (${currencyAr(doc.locale.currency)})`} /></td></tr>
              {sums.map((r, i) => <tr key={i} className={r.grand ? "grand" : ""}><td><FieldSlot k={r.k} inline><L {...sumLabel(r)} /></FieldSlot></td><td className="r whitespace-nowrap"><Ltr>{r.value}</Ltr></td></tr>)}
            </tbody></table>
          ),

          words: w.en || w.ar || doc.marginNote ? (
            <div className="keep">
              {w.en && <div><b>{label(s, "words", "Amount in words")}:</b> {w.en}</div>}
              {w.ar && <div dir="rtl" lang="ar" className="ar text-right"><b>{AR.words}:</b> {w.ar}</div>}
              {doc.marginNote && <div className="mt-1 text-[0.9em]">{doc.marginNote}</div>}
            </div>
          ) : null,

          notes: doc.notes || doc.repairNote || doc.loyalty ? <NotesBlock doc={doc} title={<L en="Notes" ar={AR.notes} />} /> : null,

          terms: s.footer.terms ? <div className="keep whitespace-pre-wrap text-[0.95em]"><b><L en="Terms" ar={GRID_AR.terms} />: </b>{s.footer.terms}</div> : null,

          // the box that closes the page: bank account | QR | address; without bank details, the QR alone
          qr: qr || s.footer.bank ? (
            <div className="bottom keep">
              {s.footer.bank ? (
                <table className="foot3"><tbody><tr>
                  <td><div className="text-[1.1em] font-bold"><L en="Bank account details" ar={GRID_AR.bank} stack /></div><div className="whitespace-pre-wrap">{s.footer.bank}</div></td>
                  {qr && <td className="q"><Qr svg={qr.svg} mm={QR_MM[s.qr.size]} /></td>}
                  {sl.address && <td><div className="text-[1.1em] font-bold"><L en="Address" ar={AR.address} stack /></div><div>{sl.address}</div></td>}
                </tr></tbody></table>
              ) : qr && <Qr svg={qr.svg} mm={QR_MM[s.qr.size]} />}
              {/* only once ZATCA's own number is on it: a bill still waiting is not yet an e-invoice */}
              {doc.zatcaUuid && !s.footer.signature && <div className="muted pt-1 text-center text-[0.87em]"><L en="System-generated electronic invoice; no signature required." ar={GRID_AR.auto} /></div>}
            </div>
          ) : null,

          signature: s.footer.signature ? (
            <div className="keep grid grid-cols-2 gap-6">
              {[["Authorized signatory", GRID_AR.sign], ["Customer signature", GRID_AR.customerSign]].map(([en, ar]) => (
                <div key={en} className={s.footer.stamp ? "pt-20" : "pt-12"}><div className="border-t border-[var(--line)] pt-1"><L en={en!} ar={ar} /></div></div>
              ))}
            </div>
          ) : null,

          footer: <FooterBlock doc={doc} s={s} fallback="" />,
        }} />
      </div>
    </A4Sheet>
  );
}

const Qr = ({ svg, mm }: { svg: string; mm: number }) => <div className="mx-auto [&>svg]:h-full [&>svg]:w-full" style={{ width: `${mm}mm`, height: `${mm}mm` }} dangerouslySetInnerHTML={{ __html: svg }} />;

/** "ريال سعودي" for SAR — the currency's Arabic name from the platform, else its code. */
function currencyAr(code: string) {
  try { return new Intl.DisplayNames(["ar"], { type: "currency" }).of(code) ?? code; } catch { return code; }
}

/** The Arabic template's header: name, address and numbers on the right, the logo on the left. */
function ArabicHeader({ doc, s }: { doc: PrintDoc; s: TemplateSettings }) {
  const sl = doc.seller;
  const n = sellerNames(doc, s);
  const crn = sl.crn || sl.otherId;
  const logo = s.header.logoUrl || sl.logoUrl;
  return (
    <header className="flex items-center justify-between gap-6 border-b-2 border-[var(--accent)] pb-3">
      <div className="space-y-0.5">
        <div className="text-[1.5em] font-bold leading-tight">{n.ar ?? n.en}</div>
        {sl.branch && <F s={s} k="seller.branch"><div className="font-medium">{sl.branch}</div></F>}
        {sl.address && <F s={s} k="seller.address"><div>{sl.address}</div></F>}
        {s.header.lines.length > 0 && <F s={s} k="seller.lines">{s.header.lines.map((l, i) => <div key={i}>{l}</div>)}</F>}
        {(sl.phone || sl.email) && <F s={s} k="seller.contact"><div><Ltr>{[sl.phone, sl.email].filter(Boolean).join(" · ")}</Ltr></div></F>}
        <div>{AR.vat}: <b><Ltr>{sl.taxNumber || "—"}</Ltr></b></div>
        {crn && <F s={s} k="seller.crNo"><div>{AR.crn}: <b><Ltr>{crn}</Ltr></b></div></F>}
      </div>
      {logo && (
        // eslint-disable-next-line @next/next/no-img-element -- print page: the logo is on any host
        <img src={logo} alt="" className="max-h-24 max-w-[70mm] object-contain" />
      )}
    </header>
  );
}

function Items({ doc, f, s, L, arOnly }: { doc: PrintDoc; f: PrintFormat; s: TemplateSettings; arOnly: boolean; L: (p: LabelProps) => ReactNode }) {
  const vat = doc.tax.tax;
  const incl = s.columns.unitPriceIncl;
  const th = (en: string, ar: string) => <L en={en} ar={ar} stack />;
  const cols: Col[] = [
    { key: "no", th: arOnly ? "م" : "#", thClass: "w-[4%]", tdClass: "c", td: (_r, i) => i + 1 },
    { key: "item", th: th(label(s, "item", "Description"), GRID_AR.description), td: (r) => (<>
      <div><bdi>{arOnly ? r.nameAr || r.name : r.name}</bdi></div>
      {!arOnly && r.nameAr && <div className="ar text-left">{r.nameAr}</div>}
      {s.columns.sku && r.sku && <div className="muted text-[0.9em]"><Ltr>{r.sku}</Ltr></div>}
      {r.note && <div className="muted whitespace-pre-wrap text-[0.9em]">{r.note}</div>}
      {r.usedNote && <div className="muted text-[0.9em]">{r.usedNote}</div>}
      {s.columns.serial && r.serials && <div className="muted break-all font-mono text-[0.9em]">{r.serials}</div>}
    </>) },
    { key: "qty", th: th(label(s, "qty", "Qty"), AR.qty), thClass: "w-[8%]", tdClass: "c", td: (r) => <bdi dir={/[\u0600-\u06FF]/.test(r.unit ?? "") ? "rtl" : "ltr"}>{f.q(r.qty)}{r.unit ? ` ${r.unit}` : ""}</bdi> },
    { key: "rate", th: incl ? th(`Unit price (incl. ${vat})`, GRID_AR.priceIncl) : th(label(s, "rate", `Unit price (excl. ${vat})`), AR.unitPrice), thClass: "w-[11%]", tdClass: "r", td: (r) => f.n2(incl ? r.rateInc : r.rateExc) },
    ...(s.columns.discount ? [{ key: "discount", th: th("Discount", AR.discount), thClass: "w-[9%]", tdClass: "r", td: (r) => f.n2(r.discExc) } satisfies Col] : []),
    { key: "taxable", th: th("Taxable amount", AR.taxable), thClass: "w-[12%]", tdClass: "r", td: (r) => (r.margin ? "—" : f.n2(r.taxable)) },
    { key: "tax", th: th(`${vat} %`, GRID_AR.vatPct), thClass: "w-[8%]", tdClass: "c", td: (r) => (r.margin ? "—" : `${r.taxRate}%`) },
    { key: "tax", th: th(`${vat} amount`, AR.taxAmount), thClass: "w-[10%]", tdClass: "r", td: (r) => (r.margin ? "—" : f.n2(r.tax)) },
    { key: "amount", th: th(`Total (incl. ${vat})`, AR.grand), thClass: "w-[12%]", tdClass: "r", td: (r) => f.n2(r.amount) },
  ];
  // ZATCA: the VAT columns stay on a tax invoice whatever the company hides
  return <ColumnTable cols={cols} doc={doc} s={{ ...s, layout: { ...s.layout, hiddenColumns: s.layout.hiddenColumns.filter((k) => k !== "tax" && k !== "taxable") } }} className="gitems" footLabel={false} />;
}
