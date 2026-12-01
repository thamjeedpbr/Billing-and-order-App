/**
 * `a4.standard` — the A4 tax invoice (docs/33 §4). P0: the same layout the sales invoice printed before
 * (QR beside the heading); P1 moves the QR to the bottom-left block on every template.
 */
import type { SalePrintDoc } from "@/lib/print/doc";
import { printFormat } from "@/lib/print/format";
import { ReceiptAutoPrint } from "@/components/print/auto-print";
import { A4_CSS, CancelledStamp, DocHeader, ItemsTable, PartyBlock, SignOff, TotalsBlock, WordsBlock } from "@/components/print/blocks/a4";

export function A4Standard({ doc, autoClose = false }: { doc: SalePrintDoc; autoClose?: boolean }) {
  const f = printFormat(doc.locale);
  return (
    <div className="a4 relative mx-auto bg-white text-[11.5px] leading-snug text-[#111827] shadow-[0_4px_24px_rgba(0,0,0,.12)] print:shadow-none">
      <style>{A4_CSS}</style>
      <CancelledStamp doc={doc} />
      <DocHeader doc={doc} f={f} />
      <PartyBlock doc={doc} f={f} />
      <ItemsTable doc={doc} f={f} />
      <section className="mt-4 grid grid-cols-[1fr_78mm] gap-6 border-t border-[#d1d5db] pt-4" style={{ breakInside: "avoid" }}>
        <WordsBlock doc={doc} f={f} />
        <TotalsBlock doc={doc} f={f} />
      </section>
      <SignOff doc={doc} />
      <div className="no-print absolute -bottom-12 left-0 right-0"><ReceiptAutoPrint kind="document" autoClose={autoClose} /></div>
    </div>
  );
}
