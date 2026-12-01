/**
 * `a4.uae` — United Arab Emirates, FTA tax invoice (docs/33 §2): "Tax Invoice" heading, the supplier's and the
 * customer's TRN in the header boxes, VAT rate and amount per line, the VAT total in AED, Arabic optional.
 */
import { printFormat } from "@/lib/print/format";
import { HsnSummary, ItemsTable, Label, QrBlock, SellerBlock, SignOff, TotalsBlock, WordsBlock, metaRows } from "@/components/print/blocks/a4";
import { AR, heading, label } from "@/components/print/blocks/common";
import { A4Sheet, type TemplateProps } from "./page";

export function A4Uae(p: TemplateProps) {
  const { doc, s } = p;
  const f = printFormat(doc.locale, s.dateFormat);
  const b = { doc, f, s };
  const h = heading(doc, s);
  const c = doc.customer;
  return (
    <A4Sheet {...p}>
      <header className="flex items-start justify-between gap-6 pb-3">
        <SellerBlock doc={doc} s={{ ...s, header: { ...s.header, showTaxNo: false } }} />
        <div className="shrink-0 text-right">
          <div className="text-[1.7em] font-bold uppercase tracking-[.06em] text-[var(--accent)]">{h.en}</div>
          {h.ar && <div className="ar text-[1.3em] font-bold">{h.ar}</div>}
        </div>
      </header>
      {/* TRN band: what the FTA asks every tax invoice to show up front */}
      <div className="grid grid-cols-2 gap-3 rounded border border-[var(--accent)] p-3">
        <div>
          <Label>Supplier TRN{h.ar ? ` · ${AR.vat}` : ""}</Label>
          <div className="font-mono text-[1.15em] font-semibold">{doc.seller.taxNumber || "—"}</div>
        </div>
        <table className="!w-auto justify-self-end"><tbody>
          {metaRows(b).map((m) => <tr key={m.label}><td className="muted pr-3">{m.label}</td><td className={`r ${m.mono ? "font-mono" : ""} ${m.strong ? "font-semibold" : ""}`}>{m.value}</td></tr>)}
        </tbody></table>
      </div>
      <section className="grid grid-cols-2 gap-6 py-4">
        <div>
          <Label>{label(s, "customer", doc.partyRole)}</Label>
          {c ? (<>
            <div className="text-[1.13em] font-semibold">{c.name}</div>
            {c.company && <div>{c.company}</div>}
            {s.party.showAddress && c.address && <div className="muted">{c.address}</div>}
            {s.party.showPhone && c.phone && <div className="muted">Ph: {c.phone}</div>}
            <div className="mt-1 font-medium">Customer TRN: <span className="font-mono">{c.taxNumber || "—"}</span></div>
          </>) : <div className="text-[1.13em] font-semibold">Walk-in customer</div>}
        </div>
        <div className="text-right">
          <Label>Details</Label>
          {doc.branch && <div>Branch: {doc.branch}</div>}
          {doc.preparedBy && <div>Prepared by: {doc.preparedBy}</div>}
          {doc.paymentStatus && <div>Status: <span className="font-semibold">{doc.paymentStatus}</span></div>}
          <div className="muted">Amounts in {doc.locale.currency}</div>
        </div>
      </section>
      <ItemsTable {...b} />
      <section className="keep mt-4 grid grid-cols-[1fr_80mm] gap-6 border-t border-[#d1d5db] pt-4">
        <WordsBlock {...b} />
        <div className="space-y-2">
          <TotalsBlock {...b} />
          <div className="rounded bg-[color-mix(in_srgb,var(--accent)_8%,#fff)] px-3 py-2 text-right font-semibold">VAT total ({doc.locale.currency}): {f.n2(doc.totals.taxCharged)}</div>
        </div>
      </section>
      <HsnSummary doc={doc} f={f} />
      <div className="mt-6"><QrBlock doc={doc} s={s} /></div>
      <SignOff doc={doc} s={s} />
    </A4Sheet>
  );
}
