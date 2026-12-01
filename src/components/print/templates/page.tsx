/** The A4 sheet every A4 template sits on: paper CSS, the cancelled / draft stamp, the copy label, Print again. */
import type { PrintDoc } from "@/lib/print/doc";
import type { TemplateSettings } from "@/lib/print/settings";
import { ReceiptAutoPrint } from "@/components/print/auto-print";
import { CancelledStamp, a4Css } from "@/components/print/blocks/a4";

export type TemplateProps = {
  doc: PrintDoc;
  s: TemplateSettings;
  autoClose?: boolean;
  /** India: "Original for recipient" / "Duplicate for transporter" / "Triplicate for supplier" */
  copy?: string | null;
  /** more sheets follow (copies): no Print-again bar, a page break after */
  more?: boolean;
};

export function A4Sheet({ doc, s, copy, more, extraCss = "", children, autoClose }: TemplateProps & { extraCss?: string; children: React.ReactNode }) {
  return (
    // `.tpl`: the company's own CSS is nested under it (lib/print/html.ts scopedCss)
    <div className="tpl" style={more ? { breakAfter: "page" } : undefined}>
    <div className="a4 relative mx-auto bg-white leading-snug shadow-[0_4px_24px_rgba(0,0,0,.12)] print:shadow-none">
      <style>{a4Css(s) + extraCss}</style>
      <CancelledStamp doc={doc} />
      {copy && <div className="absolute right-[12mm] top-[5mm] text-[0.85em] font-semibold uppercase tracking-wider text-[#6b7280]">{copy}</div>}
      {children}
      {!more && <div className="no-print absolute -bottom-12 left-0 right-0"><ReceiptAutoPrint kind="document" autoClose={autoClose} /></div>}
    </div>
    </div>
  );
}
