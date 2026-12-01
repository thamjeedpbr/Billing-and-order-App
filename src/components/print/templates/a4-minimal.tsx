/**
 * `a4.minimal` — letterhead, light lines (docs/33 §2): quotation, delivery note, payment receipt, agreements.
 * The company's letterhead image or HTML across the top (Settings › Print templates › Header), else its name.
 */
import { printFormat } from "@/lib/print/format";
import { FooterBlock, ItemsTable, Label, QrBlock, Sections, SellerBlock, SignatureBlock, TermsBlock, TotalsBlock, WordsBlock, metaRows } from "@/components/print/blocks/a4";
import { heading, label } from "@/components/print/blocks/common";
import { A4Sheet, type TemplateProps } from "./page";

const CSS = `.min .items th { background: transparent; border-bottom: 1px solid var(--ink); } .min .items td { border-bottom: 1px solid color-mix(in srgb, var(--line) 15%, #fff); }`;

export const A4_MINIMAL_SECTIONS = ["header", "title", "party", "items", "totals", "qr", "terms", "signature", "footer"] as const;

export function A4Minimal(p: TemplateProps) {
  const { doc, s } = p;
  const f = printFormat(doc.locale, s.dateFormat);
  const b = { doc, f, s };
  const h = heading(doc, s);
  const c = doc.customer;
  return (
    <A4Sheet {...p} extraCss={CSS}>
      <div className="min">
        <Sections s={s} order={A4_MINIMAL_SECTIONS} parts={{
          header: <SellerBlock doc={doc} s={s} />,
          title: (
            <div className="mt-6 flex items-end justify-between border-b border-[var(--ink)] pb-2">
              <div>
                <div className="text-[1.9em] font-light tracking-tight">{h.en}</div>
                {h.ar && <div className="ar text-[1.3em]">{h.ar}</div>}
              </div>
              <table className="!w-auto"><tbody>
                {metaRows(b).map((m) => <tr key={m.label}><td className="muted pr-3">{m.label}</td><td className={`r ${m.mono ? "font-mono" : ""}`}>{m.value}</td></tr>)}
              </tbody></table>
            </div>
          ),
          party: (
            <section className="py-4">
              <Label>{label(s, "customer", doc.partyRole)}</Label>
              {c ? (<>
                <div className="text-[1.13em] font-semibold">{c.name}{c.company ? ` · ${c.company}` : ""}</div>
                {s.party.showAddress && c.address && <div className="muted">{c.address}</div>}
                <div className="muted">{[s.party.showPhone && c.phone, s.party.showTaxNo && c.taxNumber && `${c.taxLabel}: ${c.taxNumber}`].filter(Boolean).join(" · ")}</div>
              </>) : <div className="font-semibold">Walk-in customer</div>}
            </section>
          ),
          items: <ItemsTable {...b} />,
          totals: (
            <section className="keep mt-4 grid grid-cols-[1fr_74mm] gap-6 pt-2">
              <WordsBlock {...b} />
              <TotalsBlock {...b} />
            </section>
          ),
          qr: <div className="mt-6"><QrBlock doc={doc} s={s} /></div>,
          terms: <TermsBlock s={s} />,
          signature: <SignatureBlock doc={doc} s={s} />,
          footer: <FooterBlock doc={doc} s={s} />,
        }} />
      </div>
    </A4Sheet>
  );
}
