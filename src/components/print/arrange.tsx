"use client";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";

/**
 * Drag and arrange on the template itself (Settings › Print templates › the editor's preview): each section of the
 * page can be dragged above, below or beside another and aligned left / centre / right; each column heading of the
 * items table can be dragged, hidden or made wider / narrower by its right edge; each single field (customer phone,
 * branch, a totals row…) has a − to take it off. Only inside `<ArrangeProvider>` (the editor); on a real print page
 * the slots render their children untouched.
 */
export type Drop = "before" | "after" | "left" | "right" | "above" | "below";
export type Align = "left" | "center" | "right";
type Arrange = {
  sectionLabel: (k: string) => string;
  moveSection: (from: string, to: string, pos: Drop) => void;
  hideSection: (k: string) => void;
  alignSection: (k: string, a: Align) => void;
  /** null = the template's own place */
  sectionAlign: (k: string) => Align | null;
  /** shares a row with other sections */
  joined: (k: string) => boolean;
  ownRow: (k: string) => void;
  /** sections that always print (no Hide) */
  required: readonly string[];
  moveColumn: (from: string, to: string, after: boolean) => void;
  hideColumn: (k: string) => void;
  /** columns that can't be hidden */
  fixedColumns: readonly string[];
  /** % of the table's width; null = the template's own */
  setColumnWidth: (k: string, pct: number | null) => void;
  hideField: (k: string) => void;
  fieldLabel: (k: string) => string;
};
const Ctx = createContext<Arrange | null>(null);

export function ArrangeProvider({ value, children }: { value: Arrange; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

const SECTION_MIME = "application/x-print-section";
const COLUMN_MIME = "application/x-print-column";
/** which kind of thing is being dragged (dataTransfer types are readable during dragover; values are not) */
let dragging: { mime: string; key: string } | null = null;

/** Before or after the target: the pointer's half of the box (vertical for sections, horizontal for columns). */
function side(e: React.DragEvent, horizontal: boolean) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return horizontal ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + r.height / 2;
}

/**
 * Where a section dropped on another lands: its left / right quarter = a new column beside it; else above / below
 * it — in its column when it shares a row with others (`inRow`), else a row of its own.
 */
function dropAt(e: React.DragEvent, inRow: boolean): Drop {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const edge = Math.min(r.width * 0.25, 120);
  if (e.clientX < r.left + edge) return "left";
  if (e.clientX > r.right - edge) return "right";
  const low = e.clientY > r.top + r.height / 2;
  return inRow ? (low ? "below" : "above") : low ? "after" : "before";
}

const LINE: Record<Drop, string> = {
  before: "inset-x-0 -top-[3px] h-[3px]", after: "inset-x-0 -bottom-[3px] h-[3px]", above: "inset-x-0 -top-[3px] h-[3px]", below: "inset-x-0 -bottom-[3px] h-[3px]",
  left: "inset-y-0 -left-[3px] w-[3px]", right: "inset-y-0 -right-[3px] w-[3px]",
};
const chipBtn = "pointer-events-auto rounded bg-white/20 px-1 hover:bg-white/35";

/** One section of the page: draggable with its name, alignment and Hide on hover, a line where it will land. */
export function SectionSlot({ k, inRow = false, children }: { k: string; inRow?: boolean; children: ReactNode }) {
  const a = useContext(Ctx);
  const [over, setOver] = useState<Drop | null>(null);
  const [lifted, setLifted] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  if (!a) return <>{children}</>;
  const accepts = () => dragging?.mime === SECTION_MIME && dragging.key !== k;
  const al = a.sectionAlign(k);
  const alignBtn = (to: Align, sign: string, what: string) => (
    <button type="button" className={`${chipBtn} ${al === to ? "!bg-white !text-[#2563eb]" : ""}`} onClick={(e) => { e.stopPropagation(); a.alignSection(k, to); }} title={al === to ? "Back to the template's place" : `Align ${what}`} aria-label={`Align ${a.sectionLabel(k)} ${what}`}>{sign}</button>
  );
  return (
    <div
      ref={ref}
      data-section={k}
      draggable
      onDragStart={(e) => {
        e.stopPropagation();
        dragging = { mime: SECTION_MIME, key: k };
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(SECTION_MIME, k);
        e.dataTransfer.setData("text/plain", a.sectionLabel(k));
        setLifted(true);
      }}
      onDragEnd={() => { dragging = null; setLifted(false); setOver(null); }}
      onDragOver={(e) => { if (!accepts()) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = "move"; setOver(dropAt(e, inRow)); }}
      onDragLeave={(e) => { if (!ref.current?.contains(e.relatedTarget as Node)) setOver(null); }}
      onDrop={(e) => {
        if (!accepts()) return;
        e.preventDefault(); e.stopPropagation();
        const from = dragging!.key;
        setOver(null);
        a.moveSection(from, k, dropAt(e, inRow));
      }}
      className={`group/sec relative cursor-move rounded-sm outline-offset-2 hover:outline hover:outline-1 hover:outline-dashed hover:outline-[#2563eb] ${lifted ? "opacity-40" : ""}`}
    >
      {over && <div className={`pointer-events-none absolute z-20 rounded bg-[#2563eb] ${LINE[over]}`} />}
      {over && over !== "before" && over !== "after" ? <div className={`pointer-events-none absolute z-20 rounded bg-[#2563eb] px-1.5 py-0.5 font-sans text-[11px] font-semibold text-white ${over === "left" ? "left-1 top-1" : over === "right" ? "right-1 top-1" : over === "above" ? "left-1 top-1" : "bottom-1 left-1"}`}>{over === "left" || over === "right" ? "New column" : "Same column"}</div> : null}
      <div className="no-print pointer-events-none absolute -top-4 left-0 z-10 hidden items-center gap-1 whitespace-nowrap rounded bg-[#2563eb] px-2 py-1 font-sans text-[13px] font-semibold leading-none text-white shadow group-hover/sec:flex">
        <span aria-hidden>⠿</span>{a.sectionLabel(k)}
        <span className="ml-1 flex gap-0.5">{alignBtn("left", "⇤", "left")}{alignBtn("center", "↔", "centre")}{alignBtn("right", "⇥", "right")}</span>
        {a.joined(k) && <button type="button" className={chipBtn} onClick={(e) => { e.stopPropagation(); a.ownRow(k); }} title="Put it on its own row again">Own row</button>}
        {!a.required.includes(k) && (
          <button type="button" className={chipBtn} onClick={(e) => { e.stopPropagation(); a.hideSection(k); }} title="Hide this section (bring it back under Layout)">Hide</button>
        )}
      </div>
      {children}
    </div>
  );
}

/**
 * A column of sections in a row (words and payments on the left, QR in the middle, totals on the right). On the
 * editor's preview a handle on its right edge sets its width (% of the row; double-click: as the template).
 * `basis`: its own size when nobody set one (null = share the room left).
 */
export function SectionColumn({ k, width, basis, last, children }: { k: string; width?: number; basis: string | null; last: boolean; children: ReactNode }) {
  const a = useContext(Ctx);
  const style: React.CSSProperties = width ? { flex: `0 1 ${width}%`, minWidth: 0 } : basis ? { flex: `0 0 ${basis}`, minWidth: 0 } : { flex: "1 1 0%", minWidth: 0 };
  if (!a || last) return <div style={style}>{children}</div>;
  const startResize = (e: React.PointerEvent<HTMLSpanElement>) => {
    e.preventDefault(); e.stopPropagation();
    const col = e.currentTarget.parentElement as HTMLElement;
    const row = col.parentElement as HTMLElement;
    const x0 = e.clientX, w0 = col.getBoundingClientRect().width, rw = row.getBoundingClientRect().width;
    let pct = (w0 / rw) * 100;
    const h = e.currentTarget;
    h.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => { pct = Math.min(90, Math.max(5, ((w0 + ev.clientX - x0) / rw) * 100)); col.style.flex = `0 1 ${pct.toFixed(1)}%`; };
    const up = () => { h.removeEventListener("pointermove", move); h.removeEventListener("pointerup", up); h.removeEventListener("pointercancel", up); a.setColumnWidth(`sec:${k}`, Math.round(pct * 10) / 10); };
    h.addEventListener("pointermove", move); h.addEventListener("pointerup", up); h.addEventListener("pointercancel", up);
  };
  return (
    <div style={{ ...style, position: "relative" }} className="group/scol">
      {children}
      <span
        role="separator" aria-orientation="vertical" aria-label="Column width" title="Drag to make this column wider or narrower · double-click: as the template"
        data-resize={`sec:${k}`} draggable={false}
        onDragStart={(e) => { e.preventDefault(); e.stopPropagation(); }}
        onPointerDown={startResize}
        onDoubleClick={(e) => { e.stopPropagation(); a.setColumnWidth(`sec:${k}`, null); }}
        className="no-print absolute -right-[3.5mm] top-0 z-30 h-full w-[8px] cursor-col-resize rounded bg-[#2563eb]/0 hover:bg-[#2563eb]/50 group-hover/scol:bg-[#2563eb]/20"
      />
    </div>
  );
}

/**
 * A column heading of the items table: drag it left or right; Hide on hover; drag its right edge to make it wider or
 * narrower. `as`: th (A4) or td (thermal head). `width`: % of the table (the company's), split over `cells` headings.
 */
export function ColumnHead({ k, as: Tag = "th", className, width, cells = 1, children }: { k: string; as?: "th" | "td"; className?: string; width?: number; cells?: number; children?: ReactNode }) {
  const a = useContext(Ctx);
  const [over, setOver] = useState<"before" | "after" | null>(null);
  const resizing = useRef(false);
  const style = width ? { width: `${+(width / cells).toFixed(2)}%` } : undefined;
  if (!a) return <Tag className={className} style={style}>{children}</Tag>;
  const accepts = () => dragging?.mime === COLUMN_MIME && dragging.key !== k;

  const startResize = (e: React.PointerEvent<HTMLSpanElement>) => {
    e.preventDefault(); e.stopPropagation();
    const cell = e.currentTarget.parentElement as HTMLElement;
    const table = cell.closest("table");
    if (!table) return;
    resizing.current = true;
    const x0 = e.clientX;
    const w0 = cell.getBoundingClientRect().width;
    const tw = table.getBoundingClientRect().width;
    let pct = (w0 / tw) * 100 * cells;
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      pct = Math.min(90, Math.max(2, ((w0 + ev.clientX - x0) / tw) * 100 * cells));
      cell.style.width = `${(pct / cells).toFixed(2)}%`;
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      resizing.current = false;
      a.setColumnWidth(k, Math.round(pct * 10) / 10);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };

  return (
    <Tag
      className={`${className ?? ""} group/col relative cursor-move hover:outline hover:outline-1 hover:outline-dashed hover:outline-[#2563eb]`}
      style={style}
      draggable
      data-column={k}
      onDragStart={(e) => {
        if (resizing.current) { e.preventDefault(); return; }
        e.stopPropagation(); dragging = { mime: COLUMN_MIME, key: k }; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData(COLUMN_MIME, k); e.dataTransfer.setData("text/plain", k);
      }}
      onDragEnd={() => { dragging = null; setOver(null); }}
      onDragOver={(e) => { if (!accepts()) return; e.preventDefault(); e.stopPropagation(); setOver(side(e, true) ? "after" : "before"); }}
      onDragLeave={() => setOver(null)}
      onDrop={(e) => { if (!accepts()) return; e.preventDefault(); e.stopPropagation(); const from = dragging!.key; setOver(null); a.moveColumn(from, k, side(e, true)); }}
    >
      {over && <span className={`pointer-events-none absolute inset-y-0 z-20 w-[3px] bg-[#2563eb] ${over === "before" ? "-left-[2px]" : "-right-[2px]"}`} />}
      {children}
      {!a.fixedColumns.includes(k) && (
        <button type="button" className="no-print absolute -top-3 right-2 z-10 hidden rounded bg-[#2563eb] px-1 font-sans text-[12px] font-semibold normal-case leading-[18px] tracking-normal text-white group-hover/col:block" onClick={(e) => { e.stopPropagation(); a.hideColumn(k); }} title="Hide this column">Hide</button>
      )}
      <span
        role="separator" aria-orientation="vertical" aria-label={`Width of ${k}`} title="Drag to make the column wider or narrower · double-click: as the template"
        data-resize={k}
        draggable={false}
        onDragStart={(e) => { e.preventDefault(); e.stopPropagation(); }}
        onPointerDown={startResize}
        onDoubleClick={(e) => { e.stopPropagation(); a.setColumnWidth(k, null); }}
        className="no-print absolute -right-[3px] top-0 z-30 h-full w-[7px] cursor-col-resize opacity-0 hover:bg-[#2563eb]/60 hover:opacity-100 group-hover/col:opacity-100 group-hover/col:bg-[#2563eb]/30"
      />
    </Tag>
  );
}

/**
 * One field of a section (customer phone, our tax number, a totals row…): on the editor's preview, a − on hover
 * takes it off the page (it comes back under Layout › Hidden fields). `fixed`: the country needs it, no −.
 * `inline` for a field inside a line of text or a table cell.
 */
export function FieldSlot({ k, inline = false, fixed = false, children }: { k?: string; inline?: boolean; fixed?: boolean; children: ReactNode }) {
  const a = useContext(Ctx);
  if (!a || !k || fixed) return <>{children}</>;
  const Tag = inline ? "span" : "div";
  return (
    <Tag data-field={k} className={`group/fld relative ${inline ? "" : "block"} rounded-[2px] hover:bg-[#2563eb]/[.07] hover:outline hover:outline-1 hover:outline-[#2563eb]/50`}>
      {children}
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); e.preventDefault(); a.hideField(k); }}
        onMouseDown={(e) => e.stopPropagation()}
        title={`Remove “${a.fieldLabel(k)}” from the page`}
        aria-label={`Remove ${a.fieldLabel(k)}`}
        className="no-print absolute -left-[18px] top-1/2 z-30 hidden h-[16px] w-[16px] -translate-y-1/2 items-center justify-center rounded-full bg-[#dc2626] font-sans text-[13px] font-bold leading-none text-white shadow group-hover/fld:flex"
      >−</button>
    </Tag>
  );
}

/** `list` with `from` moved before / after `to`. */
export function moveKey<T extends string>(list: readonly T[], from: T, to: T, after: boolean): T[] {
  const rest = list.filter((x) => x !== from);
  const at = rest.indexOf(to);
  if (at < 0) return [...list];
  rest.splice(after ? at + 1 : at, 0, from);
  return rest;
}
