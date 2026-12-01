"use client";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";

/**
 * Drag and arrange on the template itself (Settings › Print templates › the editor's preview): each section of the
 * page and each column heading of the items table can be dragged to a new place, or hidden, right on the page.
 * Only inside `<ArrangeProvider>` (the editor); on a real print page the slots render their children untouched.
 */
type Arrange = {
  sectionLabel: (k: string) => string;
  moveSection: (from: string, to: string, after: boolean) => void;
  hideSection: (k: string) => void;
  /** sections that always print (no Hide) */
  required: readonly string[];
  moveColumn: (from: string, to: string, after: boolean) => void;
  hideColumn: (k: string) => void;
  /** columns that can't be hidden */
  fixedColumns: readonly string[];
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

/** One section of the page: draggable with its name and Hide on hover, a line where it will land. */
export function SectionSlot({ k, children }: { k: string; children: ReactNode }) {
  const a = useContext(Ctx);
  const [over, setOver] = useState<"before" | "after" | null>(null);
  const [lifted, setLifted] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  if (!a) return <>{children}</>;
  const accepts = () => dragging?.mime === SECTION_MIME && dragging.key !== k;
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
      onDragOver={(e) => { if (!accepts()) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = "move"; setOver(side(e, false) ? "after" : "before"); }}
      onDragLeave={(e) => { if (!ref.current?.contains(e.relatedTarget as Node)) setOver(null); }}
      onDrop={(e) => {
        if (!accepts()) return;
        e.preventDefault(); e.stopPropagation();
        const from = dragging!.key;
        setOver(null);
        a.moveSection(from, k, side(e, false));
      }}
      className={`group/sec relative cursor-move rounded-sm outline-offset-2 hover:outline hover:outline-1 hover:outline-dashed hover:outline-[#2563eb] ${lifted ? "opacity-40" : ""}`}
    >
      {over && <div className={`pointer-events-none absolute inset-x-0 z-20 h-[3px] rounded bg-[#2563eb] ${over === "before" ? "-top-[3px]" : "-bottom-[3px]"}`} />}
      <div className="no-print pointer-events-none absolute -top-4 left-0 z-10 hidden items-center gap-1 rounded bg-[#2563eb] px-2 py-1 font-sans text-[13px] font-semibold leading-none text-white shadow group-hover/sec:flex">
        <span aria-hidden>⠿</span>{a.sectionLabel(k)}
        {!a.required.includes(k) && (
          <button type="button" className="pointer-events-auto ml-1 rounded bg-white/20 px-1 hover:bg-white/35" onClick={(e) => { e.stopPropagation(); a.hideSection(k); }} title="Hide this section (bring it back under Layout)">Hide</button>
        )}
      </div>
      {children}
    </div>
  );
}

/** A column heading of the items table: drag it left or right; Hide on hover. `as`: th (A4) or td (thermal head). */
export function ColumnHead({ k, as: Tag = "th", className, children }: { k: string; as?: "th" | "td"; className?: string; children?: ReactNode }) {
  const a = useContext(Ctx);
  const [over, setOver] = useState<"before" | "after" | null>(null);
  if (!a) return <Tag className={className}>{children}</Tag>;
  const accepts = () => dragging?.mime === COLUMN_MIME && dragging.key !== k;
  return (
    <Tag
      className={`${className ?? ""} group/col relative cursor-move hover:outline hover:outline-1 hover:outline-dashed hover:outline-[#2563eb]`}
      draggable
      data-column={k}
      onDragStart={(e) => { e.stopPropagation(); dragging = { mime: COLUMN_MIME, key: k }; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData(COLUMN_MIME, k); e.dataTransfer.setData("text/plain", k); }}
      onDragEnd={() => { dragging = null; setOver(null); }}
      onDragOver={(e) => { if (!accepts()) return; e.preventDefault(); e.stopPropagation(); setOver(side(e, true) ? "after" : "before"); }}
      onDragLeave={() => setOver(null)}
      onDrop={(e) => { if (!accepts()) return; e.preventDefault(); e.stopPropagation(); const from = dragging!.key; setOver(null); a.moveColumn(from, k, side(e, true)); }}
    >
      {over && <span className={`pointer-events-none absolute inset-y-0 z-20 w-[3px] bg-[#2563eb] ${over === "before" ? "-left-[2px]" : "-right-[2px]"}`} />}
      {children}
      {!a.fixedColumns.includes(k) && (
        <button type="button" className="no-print absolute -top-3 right-0 z-10 hidden rounded bg-[#2563eb] px-1 font-sans text-[12px] font-semibold normal-case leading-[18px] tracking-normal text-white group-hover/col:block" onClick={(e) => { e.stopPropagation(); a.hideColumn(k); }} title="Hide this column">Hide</button>
      )}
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
