/**
 * `a4.minimal` — letterhead, light lines (docs/33 §2): quotation, delivery note, payment receipt, agreements.
 * The company's letterhead image or HTML across the top (Settings › Print templates › Header), else its name.
 */
import { printFormat } from "@/lib/print/format";
import { F, FooterBlock, ItemsTable, Label, MetaLabel, QrBlock, Sections, SellerBlock, SignatureBlock, TermsBlock, BOTTOM_SECTIONS, bottomParts, metaRows } from "@/components/print/blocks/a4";
import { fieldShown } from "@/lib/print/settings";
import { heading, label } from "@/components/print/blocks/common";
import { A4Sheet, type TemplateProps } from "./page";

const CSS = `.min .items th { background: transparent; border-bottom: 1px solid var(--ink); } .min .items td { border-bottom: 1px solid color-mix(in srgb, var(--line) 15%, #fff); }`;

export const A4_MINIMAL_SECTIONS = ["header", "title", "party", "items", ...BOTTOM_SECTIONS, "qr", "terms", "signature", "footer"] as const;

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
                {metaRows(b).map((m) => <tr key={m.label}><td className="muted pr-3"><MetaLabel m={m} /></td><td className={`r ${m.mono ? "font-mono" : ""}`}>{m.value}</td></tr>)}
              </tbody></table>
            </div>
          ),
          party: (
            <section className="py-4">
              <Label>{label(s, "customer", doc.partyRole)}</Label>
              {c ? (<>
                <div className="text-[1.13em] font-semibold">{c.name}{c.company && <F s={s} k="party.company" inline> · {c.company}</F>}</div>
                {c.address && <F s={s} k="party.address"><div className="muted">{c.address}</div></F>}
                <div className="muted">
                  {c.phone && <F s={s} k="party.phone" inline>{c.phone}</F>}
                  {c.phone && c.taxNumber && fieldShown(s, "party.phone") && fieldShown(s, "party.taxNo") && " · "}
                  {c.taxNumber && <F s={s} k="party.taxNo" inline>{c.taxLabel}: {c.taxNumber}</F>}
                </div>
              </>) : <div className="font-semibold">Walk-in customer</div>}
            </section>
          ),
          items: <ItemsTable {...b} />,
          ...bottomParts(b),
          qr: <div className="mt-6"><QrBlock doc={doc} s={s} /></div>,
          terms: <TermsBlock s={s} />,
          signature: <SignatureBlock doc={doc} s={s} />,
          footer: <FooterBlock doc={doc} s={s} />,
        }} />
      </div>
    </A4Sheet>
  );
}
