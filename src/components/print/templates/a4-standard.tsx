/**
 * `a4.standard` — the default A4 layout for any country and document (docs/33 §2): seller and heading, parties,
 * items, words and totals, then the QR bottom-left with terms and the signature.
 */
import { printFormat } from "@/lib/print/format";
import { DocHeader, HsnSummary, ItemsTable, PartyBlock, QrBlock, SignOff, TotalsBlock, WordsBlock } from "@/components/print/blocks/a4";
import { A4Sheet, type TemplateProps } from "./page";

export function A4Standard(p: TemplateProps) {
  const { doc, s } = p;
  const f = printFormat(doc.locale, s.dateFormat);
  const b = { doc, f, s };
  return (
    <A4Sheet {...p}>
      <DocHeader {...b} />
      <PartyBlock doc={doc} s={s} />
      <ItemsTable {...b} />
      <section className="keep mt-4 grid grid-cols-[1fr_78mm] gap-6 border-t border-[#d1d5db] pt-4">
        <WordsBlock {...b} />
        <TotalsBlock {...b} />
      </section>
      {doc.tax.india && <div className="mt-4"><HsnSummary doc={doc} f={f} /></div>}
      <div className="mt-6"><QrBlock doc={doc} s={s} /></div>
      <SignOff doc={doc} s={s} />
    </A4Sheet>
  );
}
