/**
 * `PrintShell` — the standard frame for prints that are not invoices (docs/33 P4): the company's seller block or
 * letterhead, the heading in the country's words (English, Arabic when the template or ZATCA asks), the number and
 * date strip, the page itself, the footer text, and Print again. A4 or thermal (80 / 58 mm) by `paper`.
 */
import type { ReactNode } from "react";
import type { PrintDoc } from "@/lib/print/doc";
import type { ShellHead } from "@/lib/print/shell";
import type { TemplateSettings } from "@/lib/print/settings";
import { ReceiptAutoPrint } from "@/components/print/auto-print";
import { HtmlBlock, SellerBlock, a4Css, wideHeader } from "@/components/print/blocks/a4";
import { ThermalHtml, ThermalSheet } from "@/components/print/blocks/thermal";
import { customHtml, heading, sellerNames } from "@/components/print/blocks/common";

export type PaperLink = { href: string; label: string };
export type ShellMeta = Array<[string, ReactNode] | false | null | undefined>;

export function PrintShell({ head, s, paper, title, meta = [], children, footer = true, autoClose, autoPrint = true, extraCss = "", switchHref, className = "" }: {
  head: ShellHead; s: TemplateSettings; paper: "a4" | "thermal";
  /** overrides the kind's heading ("Batch job card") */
  title?: { en: string; ar?: string | null };
  meta?: ShellMeta; children: ReactNode; footer?: boolean; autoClose?: boolean; extraCss?: string;
  /** false: no print dialog on open (only Print again) */
  autoPrint?: boolean;
  /** extra classes on the A4 sheet (a stamp's `relative` box is already there) */
  className?: string;
  /** "?format=80" ↔ "?format=a4": the other papers' links under the page */
  switchHref?: PaperLink | PaperLink[];
}) {
  const papers = switchHref ? [switchHref].flat() : [];
  const doc = head as PrintDoc;
  const h0 = heading(doc, s);
  const h = title ? { en: title.en, ar: title.ar === undefined ? h0.ar : title.ar } : h0;
  const rows = meta.filter((m): m is [string, ReactNode] => !!m);
  const text = s.footer.text;
  const footHtml = footer && !!customHtml(doc, s, "footer");
  if (paper === "thermal") {
    const n = sellerNames(doc, s);
    const sl = head.seller;
    return (
      <ThermalSheet s={s} autoClose={autoClose}>
        {extraCss && <style>{extraCss}</style>}
        {s.header.mode === "html" && customHtml(doc, s, "header") ? <ThermalHtml doc={doc} s={s} which="header" /> : (<>
          <div className="c b" style={{ fontSize: 15 }}>{n.en}</div>
          {n.ar && <div className="c b ar">{n.ar}</div>}
          {sl.thermalLine && <div className="c">{sl.thermalLine}</div>}
          {s.header.lines.map((l, i) => <div key={i} className="c">{l}</div>)}
          {s.header.showTaxNo && sl.taxNumber && <div className="c">{sl.taxLabel}: {sl.taxNumber}</div>}
        </>)}
        <hr />
        <div className="c b" style={{ fontSize: 14 }}>{h.en}{h.ar ? ` · ${h.ar}` : ""}</div>
        {rows.length > 0 && <table><tbody>{rows.map(([k, v]) => <tr key={k}><td>{k}</td><td className="r b">{v}</td></tr>)}</tbody></table>}
        <hr />
        {children}
        {footHtml ? <><hr /><ThermalHtml doc={doc} s={s} which="footer" /></> : footer && text && <><hr /><div className="c" style={{ whiteSpace: "pre-wrap" }}>{text}</div></>}
        {papers.length > 0 && <div className="no-print c mt-2 flex flex-wrap justify-center gap-1.5">{papers.map((x) => <a key={x.href} className="rounded border px-3 py-1 text-[12px]" href={x.href}>{x.label}</a>)}</div>}
      </ThermalSheet>
    );
  }
  return (
    <div className="tpl">
    <div className={`a4 relative mx-auto bg-white ${className} leading-snug shadow-[0_4px_24px_rgba(0,0,0,.12)] print:shadow-none`}>
      <style>{a4Css(s) + extraCss}</style>
      <header className={wideHeader(doc, s) ? "border-b-2 border-[var(--accent)] pb-3" : "flex items-start justify-between gap-6 border-b-2 border-[var(--accent)] pb-3"}>
        <SellerBlock doc={doc} s={s} />
        <div className={wideHeader(doc, s) ? "mt-3 text-right" : "shrink-0 text-right"}>
          <div className="text-[1.55em] font-bold uppercase tracking-[.08em] text-[var(--accent)]">{h.en}</div>
          {h.ar && <div className="ar text-[1.3em] font-bold">{h.ar}</div>}
          {rows.length > 0 && <table className="ml-auto mt-2 !w-auto"><tbody>{rows.map(([k, v]) => <tr key={k}><td className="muted pr-3">{k}</td><td className="r font-semibold">{v}</td></tr>)}</tbody></table>}
        </div>
      </header>
      <div className="pt-3">{children}</div>
      {footHtml ? <div className="mt-6"><HtmlBlock doc={doc} s={s} which="footer" /></div> : footer && text && <div className="muted mt-6 whitespace-pre-wrap border-t border-[var(--line-soft)] pt-2 text-center">{text}</div>}
      <div className="no-print absolute -bottom-12 left-0 right-0">
        {papers.length > 0 && <div className="flex justify-center gap-1.5">{papers.map((x) => <a key={x.href} className="rounded border px-3 py-1 text-[12px]" href={x.href}>{x.label}</a>)}</div>}
        <ReceiptAutoPrint kind="document" autoClose={autoClose} auto={autoPrint} />
      </div>
    </div>
    </div>
  );
}
