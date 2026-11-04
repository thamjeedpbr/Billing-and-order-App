import { qParts, sliceD, type QPalette } from "@/lib/brand/q-mark";

/** The Quikpair ERP Q on its own (docs/mockups/logo.html). Sized by `className` (e.g. "h-8 w-8"); defaults to 1em. */
export function QMark({ palette = "blue", className = "h-[1em] w-[1em]", title }: { palette?: QPalette; className?: string; title?: string }) {
  const q = qParts(palette);
  return (
    <svg viewBox="0 0 512 512" className={className} role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <path d={`M${q.tail.x1} ${q.tail.y1}L${q.tail.x2} ${q.tail.y2}`} stroke={q.tail.color} strokeWidth={q.tail.width} strokeLinecap="round" />
      {q.slices.map((s, i) => <path key={i} d={sliceD(s)} fill="none" stroke={s.color} strokeWidth={q.width} />)}
      {q.caps.map((c, i) => <circle key={i} cx={c.cx} cy={c.cy} r={q.width / 2} fill={c.color} />)}
    </svg>
  );
}

/**
 * "Quikpair" with the Q as its first letter, as on quikpair.com, plus the ERP tag. Font size sets the whole lockup.
 * `tone="light"` for the navy bars: white letters and a brighter Q.
 */
export function Wordmark({ tone = "dark", erp = true, className = "" }: { tone?: "dark" | "light"; erp?: boolean; className?: string }) {
  const light = tone === "light";
  return (
    <span className={`inline-flex items-center whitespace-nowrap font-brand font-bold leading-none tracking-[-0.01em] ${light ? "text-white" : "text-brand"} ${className}`} aria-label={erp ? "Quikpair ERP" : "Quikpair"} role="img">
      <QMark palette={light ? "bright" : "blue"} className="mr-[-0.02em] h-[1.06em] w-[1.06em] translate-y-[0.03em]" />
      <span aria-hidden>uikpair</span>
      {erp && <span aria-hidden className={`ml-[0.45em] rounded-[0.35em] px-[0.5em] pb-[0.22em] pt-[0.28em] font-sans text-[0.5em] font-bold tracking-[0.08em] ${light ? "bg-white text-brand" : "bg-accent text-white"}`}>ERP</span>}
    </span>
  );
}
