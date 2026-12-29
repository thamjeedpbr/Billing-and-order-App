import type { CSSProperties } from "react";
import { PlacedEls } from "@/components/products/LabelSheet";
import { placeLayout, type LayoutDesign, type LayoutValues } from "@/lib/repair-layout";

export const LAYOUT_FONT = '"Quikpair Currency", Arial, Helvetica, sans-serif';

/** What prints on one page of a job card layout, nudged; the page itself is the caller's box. */
export function LayoutPrint({ design: d, values }: { design: LayoutDesign; values: LayoutValues }) {
  return <div className="absolute" style={{ left: `${d.nx}mm`, top: `${d.ny}mm`, width: `${d.w}mm`, height: `${d.h}mm`, fontFamily: LAYOUT_FONT }}><PlacedEls els={placeLayout(d, values)} /></div>;
}

/** Job cards on the shop's own layout: one page per job, nothing but the fields (the form picture never prints). */
export function LayoutPages({ design: d, pages, ruler }: { design: LayoutDesign; pages: Array<{ key: string | number; values: LayoutValues }>; ruler?: boolean }) {
  // a hair shorter than the paper, so rounding never pushes out an empty page
  const page: CSSProperties = { width: `${d.w}mm`, height: `${d.h - 0.2}mm` };
  return (
    <div className="lay-root text-black">
      <style>{`.lay-page { position: relative; overflow: hidden; background: #fff; margin: 0 auto 6mm; box-shadow: 0 0 0 1px #d5deea; }
        @media print { @page { size: ${d.w}mm ${d.h}mm; margin: 0; } html, body { background: #fff !important; margin: 0 !important; padding: 0 !important; } div:has(> .lay-root) { padding: 0 !important; min-height: 0 !important; background: #fff !important; } .no-print { display: none !important; }
          .lay-page { margin: 0; box-shadow: none; break-after: page; } .lay-page.last { break-after: auto; } }`}</style>
      <div className="max-w-full overflow-x-auto print:overflow-visible">
        {pages.map((p, i) => <div key={p.key} className={`lay-page ${i === pages.length - 1 ? "last" : ""}`} style={page}>{ruler && <Ruler w={d.w} h={d.h} />}<LayoutPrint design={d} values={p.values} /></div>)}
      </div>
    </div>
  );
}

/** mm marks along the top and left edges of the test page, to read how far off the print is. */
function Ruler({ w, h }: { w: number; h: number }) {
  const marks = (len: number) => Array.from({ length: Math.floor(len / 5) }, (_, i) => (i + 1) * 5).filter((n) => n < len - 1);
  return (
    <svg className="absolute inset-0" viewBox={`0 0 ${w} ${h}`} style={{ width: `${w}mm`, height: `${h}mm` }} fill="#000" stroke="#000" strokeWidth={0.15} aria-hidden>
      {marks(w).map((n) => <g key={`x${n}`}><line x1={n} x2={n} y1={0} y2={n % 10 ? 2.5 : 5} />{n % 10 === 0 && <text x={n + 0.5} y={5} fontSize={2.2} stroke="none">{n}</text>}</g>)}
      {marks(h).map((n) => <g key={`y${n}`}><line y1={n} y2={n} x1={0} x2={n % 10 ? 2.5 : 5} />{n % 10 === 0 && <text x={5.3} y={n + 0.8} fontSize={2.2} stroke="none">{n}</text>}</g>)}
    </svg>
  );
}
