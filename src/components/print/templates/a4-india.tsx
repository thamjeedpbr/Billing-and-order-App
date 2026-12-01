/**
 * `a4.india` — India, GST tax invoice (docs/33 §2; Rule 46 CGST Rules): GSTIN and state of the supplier and the
 * recipient, place of supply, HSN/SAC per line, CGST + SGST (or IGST across states) per line, HSN summary, IRN and
 * acknowledgement, the copy label (original / duplicate / triplicate), the e-invoice QR bottom-left.
 * Locked (templates/index.ts): HSN.
 */
import { printFormat } from "@/lib/print/format";
import { FooterBlock, HsnSummary, ItemsTable, Label, QrBlock, Sections, SellerBlock, SignatureBlock, TermsBlock, TotalsBlock, WordsBlock, metaRows } from "@/components/print/blocks/a4";
import { heading, label } from "@/components/print/blocks/common";
import { A4Sheet, type TemplateProps } from "./page";

const CSS = `.in .frame { border: 1px solid var(--line); } .in .frame + .frame { border-top: 0; } .in .pad { padding: 6px 8px; }`;

export const A4_INDIA_SECTIONS = ["title", "header", "party", "items", "totals", "summary", "qr", "terms", "signature", "footer"] as const;
/** Rule 46: the recipient's details and the HSN summary are part of a tax invoice */
export const A4_INDIA_REQUIRED = ["party", "summary"] as const;

export function A4India(p: TemplateProps) {
  const { doc, s } = p;
  const f = printFormat(doc.locale, s.dateFormat);
  const b = { doc, f, s };
  const h = heading(doc, s);
  const c = doc.customer;
  return (
    <A4Sheet {...p} extraCss={CSS}>
      <div className="in">
        <Sections s={s} order={A4_INDIA_SECTIONS} required={A4_INDIA_REQUIRED} parts={{
          title: (
            <div className="frame pad text-center">
              <div className="text-[1.5em] font-bold uppercase tracking-[.1em] text-[var(--accent)]">{h.en}</div>
              {doc.kind === "sale_invoice" && !doc.flags.showTax && <div className="muted text-[0.9em]">Composition taxable person / exempt supply — not eligible to collect tax</div>}
            </div>
          ),
          header: (<>
            <div className="frame grid grid-cols-[1.2fr_1fr]">
              <div className="pad border-r border-[var(--line)]"><SellerBlock doc={doc} s={s} /></div>
              <table className="self-start"><tbody>
                {metaRows(b).map((m) => <tr key={m.label} className="border-b border-[var(--line-soft)] last:border-b-0"><td className="muted px-2 py-1">{m.label}</td><td className={`r px-2 py-1 ${m.mono ? "font-mono" : ""} ${m.strong ? "font-semibold" : ""}`}>{m.value}</td></tr>)}
              </tbody></table>
            </div>
            {doc.irn && <div className="frame pad text-[0.9em]"><span className="muted">IRN: </span><span className="break-all font-mono">{doc.irn.irn}</span></div>}
          </>),
          party: (
            <div className="frame grid grid-cols-2">
              <div className="pad border-r border-[var(--line)]">
                <Label>{label(s, "customer", doc.partyRole === "Bill to" ? "Details of recipient (billed to)" : doc.partyRole)}</Label>
                {c ? (<>
                  <div className="text-[1.1em] font-semibold">{c.name}</div>
                  {c.company && <div>{c.company}</div>}
                  {s.party.showAddress && c.address && <div className="muted">{c.address}</div>}
                  {s.party.showPhone && c.phone && <div className="muted">Ph: {c.phone}</div>}
                  <div className="font-medium">GSTIN: <span className="font-mono">{c.taxNumber || "Unregistered"}</span></div>
                  {c.stateLabel && <div>State: {c.stateLabel}</div>}
                </>) : <div className="font-semibold">Walk-in customer (unregistered)</div>}
              </div>
              <div className="pad">
                <Label>Supply</Label>
                <div>Place of supply: <span className="font-semibold">{doc.placeOfSupply ?? "—"}</span></div>
                <div>Supply type: <span className="font-semibold">{doc.interState ? "Inter-state (IGST)" : "Intra-state (CGST + SGST)"}</span></div>
                {doc.branch && <div>Branch: {doc.branch}</div>}
                {doc.preparedBy && <div>Prepared by: {doc.preparedBy}</div>}
                {doc.paymentStatus && <div>Status: <span className="font-semibold">{doc.paymentStatus}</span></div>}
              </div>
            </div>
          ),
          items: <div className="mt-3"><ItemsTable {...b} gst /></div>,
          totals: (
            <section className="keep mt-4 grid grid-cols-[1fr_78mm] gap-6 border-t border-[var(--line-soft)] pt-4">
              <WordsBlock {...b} />
              <TotalsBlock {...b} />
            </section>
          ),
          summary: (<>
            <div className="mt-4"><HsnSummary doc={doc} f={f} /></div>
            <div className="mt-4 text-[0.9em]">Whether tax is payable on reverse charge: <span className="font-semibold">No</span></div>
          </>),
          qr: <div className="mt-4"><QrBlock doc={doc} s={s} /></div>,
          terms: <TermsBlock s={s} />,
          signature: <SignatureBlock doc={doc} s={s} />,
          footer: <FooterBlock doc={doc} s={s} />,
        }} />
      </div>
    </A4Sheet>
  );
}
