/**
 * `a4.standard` — the default A4 layout for any country and document (docs/33 §2): seller and heading, parties,
 * items, words and totals, then the QR bottom-left, terms, the signature and the footer. The company may drag the
 * sections into another order or hide some (Layout).
 */
import { printFormat } from "@/lib/print/format";
import { BOTTOM_SECTIONS, DocHeader, FooterBlock, HsnSummary, ItemsTable, PartyBlock, QrBlock, Sections, SignatureBlock, TermsBlock, bottomParts } from "@/components/print/blocks/a4";
import { A4Sheet, type TemplateProps } from "./page";

export const A4_STANDARD_SECTIONS = ["header", "party", "items", ...BOTTOM_SECTIONS, "summary", "qr", "terms", "signature", "footer"] as const;

export function A4Standard(p: TemplateProps) {
  const { doc, s } = p;
  const f = printFormat(doc.locale, s.dateFormat);
  const b = { doc, f, s };
  return (
    <A4Sheet {...p}>
      <Sections s={s} order={A4_STANDARD_SECTIONS} parts={{
        header: <DocHeader {...b} />,
        party: <PartyBlock doc={doc} s={s} />,
        items: <ItemsTable {...b} />,
        ...bottomParts(b),
        summary: doc.tax.india ? <div className="mt-4"><HsnSummary doc={doc} f={f} /></div> : null,
        qr: <div className="mt-6"><QrBlock doc={doc} s={s} /></div>,
        terms: <TermsBlock s={s} />,
        signature: <SignatureBlock doc={doc} s={s} />,
        footer: <FooterBlock doc={doc} s={s} />,
      }} />
    </A4Sheet>
  );
}
