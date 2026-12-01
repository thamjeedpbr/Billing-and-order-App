/**
 * `a4.saudi` — Saudi Arabia, boxed and bilingual (docs/33 §2): ZATCA tax / simplified invoice, credit and debit note.
 * Every field sits in a box with its English label, the value and its Arabic label; seller and buyer side by side
 * with VAT no., CR no. and national address; bilingual column headings; the QR box bottom-left.
 * Locked for ZATCA (templates/index.ts): the buyer's VAT no., the QR, Arabic.
 */
import type { PrintDoc } from "@/lib/print/doc";
import { printFormat, type PrintFormat } from "@/lib/print/format";
import { NotesBlock, totalRows } from "@/components/print/blocks/a4";
import { AR, QR_MM, heading, label, qrOf, sellerNames, numberLabelOf, wordsOf } from "@/components/print/blocks/common";
import { A4Sheet, type TemplateProps } from "./page";

const CSS = `
  .sa .box { border: 1px solid #9ca3af; }
  .sa .cell { border: 1px solid #9ca3af; padding: 3px 6px; vertical-align: top; }
  .sa .lab { display: flex; justify-content: space-between; gap: 8px; font-size: .82em; color: #4b5563; font-weight: 600; }
  .sa .grid-items th { background: color-mix(in srgb, var(--accent) 10%, #fff); border: 1px solid #9ca3af; padding: 4px 5px; font-size: .85em; font-weight: 600; vertical-align: bottom; }
  .sa .grid-items td { border: 1px solid #9ca3af; padding: 4px 5px; vertical-align: top; }
  .sa .grid-items tr { break-inside: avoid; }
  .sa .grid-items thead { display: table-header-group; }
`;

/** EN label · value · AR label, in one box. */
function Field({ en, ar, value, mono, className = "" }: { en: string; ar?: string; value: React.ReactNode; mono?: boolean; className?: string }) {
  return (
    <div className={`cell ${className}`}>
      <div className="lab"><span>{en}</span>{ar && <span className="ar">{ar}</span>}</div>
      <div className={`${mono ? "font-mono" : ""} font-medium`}>{value || "—"}</div>
    </div>
  );
}

/** Column heading: English over Arabic. */
const Th = ({ en, ar, r }: { en: string; ar: string; r?: boolean }) => <th className={r ? "r" : ""}><div>{en}</div><div className="ar font-medium">{ar}</div></th>;

function PartyBox({ title, ar, rows }: { title: string; ar: string; rows: Array<[string, string, string | null | undefined, boolean?]> }) {
  return (
    <div className="box">
      <div className="flex justify-between bg-[color-mix(in_srgb,var(--accent)_10%,#fff)] px-2 py-1 font-semibold"><span>{title}</span><span className="ar">{ar}</span></div>
      <table><tbody>
        {rows.map(([en, a, v, mono]) => (
          <tr key={en}><td className="cell w-[26%] text-[0.85em] font-semibold text-[#4b5563]">{en}</td><td className={`cell ${mono ? "font-mono" : ""}`}>{v || "—"}</td><td className="cell ar w-[24%] text-[0.85em] font-semibold text-[#4b5563]">{a}</td></tr>
        ))}
      </tbody></table>
    </div>
  );
}

export function A4Saudi(p: TemplateProps) {
  const { doc, s } = p;
  const f = printFormat(doc.locale, s.dateFormat);
  const h = heading(doc, { ...s, style: { ...s.style, language: "bilingual" } });
  const n = sellerNames(doc, s);
  const c = doc.customer;
  const qr = qrOf(doc, s);
  const w = wordsOf(doc, s);
  const sl = doc.seller;
  const logo = s.header.logoUrl || sl.logoUrl;
  return (
    <A4Sheet {...p} extraCss={CSS}>
      <div className="sa space-y-3">
        {/* header: English name left, logo middle, Arabic name right */}
        {s.header.mode === "letterhead" && s.header.letterheadUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- print page: the company's letterhead
          <img src={s.header.letterheadUrl} alt="" className="block max-h-[38mm] w-full object-contain" />
        ) : (
          <header className="grid grid-cols-[1fr_auto_1fr] items-center gap-4 border-b-2 border-[var(--accent)] pb-3">
            <div>
              <div className="text-[1.6em] font-bold leading-tight">{n.en}</div>
              {sl.branch && <div className="font-medium">{sl.branch}</div>}
              {s.header.lines.map((l, i) => <div key={i} className="muted">{l}</div>)}
              <div className="muted">{[sl.phone, sl.email].filter(Boolean).join(" · ")}</div>
            </div>
            {logo ? (
              // eslint-disable-next-line @next/next/no-img-element -- print page: the logo is on any host
              <img src={logo} alt="" className="h-16 w-16 object-contain" />
            ) : <div />}
            <div className="ar text-right">
              <div className="text-[1.6em] font-bold leading-tight">{n.ar || n.en}</div>
            </div>
          </header>
        )}

        {/* title bar */}
        <div className="flex items-center justify-between rounded-sm bg-[var(--accent)] px-3 py-1.5 text-white">
          <span className="text-[1.3em] font-bold uppercase tracking-wider">{h.en}</span>
          {h.ar && <span className="ar text-[1.3em] font-bold">{h.ar}</span>}
        </div>

        {/* details */}
        <div className="grid grid-cols-4">
          <Field en={label(s, "number", numberLabelOf(doc.kind))} ar={AR.number} value={doc.number} mono />
          <Field en={label(s, "date", "Issue date")} ar={AR.date} value={f.dateTime(doc.date)} />
          <Field en="Supply date" ar={AR.supplyDate} value={f.day(doc.date)} />
          <Field en={doc.dueDate ? "Due date" : "Reference"} ar={doc.dueDate ? AR.due : AR.reference} value={doc.dueDate ? f.day(doc.dueDate) : doc.reference} />
          {doc.refs.map((r) => <Field key={r.label} en={r.label} ar={r.labelAr ?? undefined} value={r.value} className="col-span-2" />)}
        </div>

        {/* seller and buyer */}
        <div className="grid grid-cols-2 gap-3">
          <PartyBox title="Seller" ar={AR.seller} rows={[
            ["Name", AR.name, n.en],
            ["VAT no.", AR.vat, sl.taxNumber, true],
            ["CR no.", AR.crn, sl.crn || sl.otherId, true],
            ["Address", AR.address, sl.address],
          ]} />
          <PartyBox title={doc.partyRole === "Bill to" ? "Buyer" : doc.partyRole} ar={AR.buyer} rows={[
            ["Name", AR.name, c ? [c.name, c.company].filter(Boolean).join(" · ") : "Walk-in customer · عميل نقدي"],
            ["VAT no.", AR.vat, c?.taxNumber, true],
            ["Phone", AR.phone, s.party.showPhone ? c?.phone : null],
            ["Address", AR.address, s.party.showAddress ? c?.address : null],
          ]} />
        </div>

        <Items doc={doc} f={f} />

        {/* words + totals */}
        <div className="keep grid grid-cols-[1fr_88mm] gap-3">
          <div className="space-y-2">
            {(w.en || w.ar) && (
              <div className="box p-2">
                <div className="lab"><span>{label(s, "words", "Amount in words")}</span><span className="ar">{AR.words}</span></div>
                {w.en && <div className="font-medium">{w.en}</div>}
                {w.ar && <div dir="rtl" lang="ar" className="ar font-medium">{w.ar}</div>}
              </div>
            )}
            {(doc.notes || doc.repairNote) && <div className="box p-2"><NotesBlock doc={doc} /></div>}
          </div>
          <table className="self-start"><tbody>
            {totalRows(doc, f, s).map((r, i) => (
              <tr key={i} className={r.grand ? "bg-[color-mix(in_srgb,var(--accent)_12%,#fff)] text-[1.1em] font-bold" : r.due ? "font-bold text-[#b91c1c]" : r.strong ? "font-semibold" : ""}>
                <td className="cell">{r.label}</td>
                <td className="cell ar text-[0.9em]">{r.ar ? AR[r.ar] : ""}</td>
                <td className="cell r whitespace-nowrap">{r.value}</td>
              </tr>
            ))}
          </tbody></table>
        </div>

        {/* QR bottom-left, signature right */}
        <div className="keep flex items-end justify-between gap-6 pt-2">
          {qr ? (
            <div className="box p-1.5">
              <div className="[&>svg]:h-full [&>svg]:w-full" style={{ width: `${QR_MM[s.qr.size]}mm`, height: `${QR_MM[s.qr.size]}mm` }} dangerouslySetInnerHTML={{ __html: qr.svg }} />
            </div>
          ) : <div />}
          <div className="flex-1 space-y-2 text-[0.9em]">
            {s.footer.terms && <div className="whitespace-pre-wrap"><span className="font-semibold">Terms · الشروط: </span>{s.footer.terms}</div>}
            {s.footer.bank && <div className="whitespace-pre-wrap"><span className="font-semibold">Bank · البنك: </span>{s.footer.bank}</div>}
            {s.footer.text && <div className="muted whitespace-pre-wrap">{s.footer.text}</div>}
          </div>
          {s.footer.signature && (
            <div className="text-center">
              <div className={s.footer.stamp ? "h-20" : "h-12"} />
              <div className="border-t border-[#9ca3af] px-8 pt-1 text-[0.9em]">Authorised signatory · <span className="ar">{AR.signature}</span></div>
            </div>
          )}
        </div>
      </div>
    </A4Sheet>
  );
}

function Items({ doc, f }: { doc: PrintDoc; f: PrintFormat }) {
  const disc = doc.flags.showDisc;
  return (
    <table className="grid-items">
      <thead><tr>
        <Th en="#" ar="م" />
        <Th en="Description" ar="الوصف" />
        <Th en="Qty" ar={AR.qty} r />
        <Th en="Unit price" ar={AR.unitPrice} r />
        {disc && <Th en="Discount" ar={AR.discount} r />}
        <Th en="Taxable" ar="الخاضع للضريبة" r />
        <Th en="VAT %" ar={AR.taxRate} r />
        <Th en="VAT" ar={AR.taxAmount} r />
        <Th en="Total incl. VAT" ar="المجموع شامل الضريبة" r />
      </tr></thead>
      <tbody>
        {doc.lines.map((r, i) => (
          <tr key={r.id}>
            <td className="muted">{i + 1}</td>
            <td>
              <div className="font-medium">{r.name}</div>
              {r.note && <div className="muted whitespace-pre-wrap text-[0.9em]">{r.note}</div>}
              {r.usedNote && <div className="muted text-[0.9em]">{r.usedNote}</div>}
              {r.serials && <div className="muted break-all font-mono text-[0.9em]">{r.serials}</div>}
            </td>
            <td className="r whitespace-nowrap">{f.q(r.qty)}{r.unit ? ` ${r.unit}` : ""}</td>
            <td className="r">{f.n2(r.rateExc)}</td>
            {disc && <td className="r">{Number(r.discExc) > 0.004 ? f.n2(r.discExc) : "—"}</td>}
            <td className="r">{f.n2(r.taxable)}</td>
            <td className="r">{r.taxRate}%</td>
            <td className="r">{f.n2(r.tax)}</td>
            <td className="r font-semibold">{f.n2(r.amount)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
