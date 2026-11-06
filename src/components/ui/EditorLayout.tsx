"use client";
import Link from "next/link";
import { useRef, type ReactNode } from "react";
import { Icon } from "@/components/shell/icons";

/**
 * Full-height create/edit workspace:
 * header strip (back · title · Minimise · hints) → [scrolling main | fixed side panel with sections + footer actions].
 * Phones (< 640 px): one column that scrolls as a whole — the form, then the side sections — with the footer
 * pinned to the bottom (docs/24 §4).
 * Wrap in <form className="contents"> so the footer buttons submit the form.
 * `onMinimise` (from useMinimisable) adds a Minimise button: the screen shrinks into the dock and the user goes back.
 */
export function EditorLayout({ backHref, title, subtitle, hints, side, footer, children, actions, onMinimise, restored }: {
  backHref: string; title: string; subtitle?: ReactNode; hints?: Array<[string, string]>; side: ReactNode; footer: ReactNode; children: ReactNode; actions?: ReactNode;
  onMinimise?: (el: HTMLElement | null) => void; restored?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  return (
    <div ref={root} className={`-m-3 flex h-[calc(100%+1.5rem)] min-h-0 flex-col max-sm:overflow-auto sm:-m-4 sm:h-[calc(100%+2rem)] ${restored ? "restoring" : ""}`}>
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-white px-3 max-sm:sticky max-sm:top-0 max-sm:z-10">
        <Link href={backHref} data-hotkey="cancel" className="-ml-1 rounded-md p-1 text-ink-soft hover:bg-sel hover:text-ink" title="Back (Esc)">
          <Icon name="back" className="h-[18px] w-[18px]" />
        </Link>
        <div className="min-w-0"><h1 className="truncate text-[17px] font-semibold leading-tight tracking-tight">{title}</h1>{subtitle && <p className="text-[12.5px] leading-tight text-ink-soft max-sm:hidden">{subtitle}</p>}</div>
        <span className="flex-1" />
        {actions && <div className="flex items-center gap-2">{actions}</div>}
        {onMinimise && (
          <button type="button" onClick={() => onMinimise(root.current)} title="Keep this open in the dock and go somewhere else" aria-label="Minimise" className="flex h-[34px] items-center gap-1.5 rounded-lg border border-line bg-white px-2.5 text-[13.5px] font-medium text-ink-soft hover:border-accent hover:text-ink">
            <Icon name="minimise" className="h-4 w-4" /><span className="max-sm:hidden">Minimise</span>
          </button>
        )}
        {hints && <span className="hidden gap-3 text-[12px] text-ink-soft xl:flex">{hints.map(([k, l]) => <span key={k}><span className="kbd">{k}</span> {l}</span>)}</span>}
      </header>
      <div className="flex min-h-0 flex-1 max-sm:contents">
        <section className="phone-form min-w-0 flex-1 overflow-auto p-3 sm:p-4 max-sm:flex-none max-sm:overflow-visible">{children}</section>
        <aside className="flex w-[360px] shrink-0 flex-col border-l border-line bg-white max-sm:contents">
          <div className="phone-form min-h-0 flex-1 overflow-auto max-sm:flex-none max-sm:overflow-visible max-sm:border-t max-sm:border-line max-sm:bg-white">{side}</div>
          <footer className="shrink-0 border-t border-line bg-white p-3 max-sm:sticky max-sm:mt-auto max-sm:bottom-0 max-sm:z-10 max-sm:pb-[max(.75rem,env(safe-area-inset-bottom))] max-sm:shadow-[0_-6px_16px_rgba(11,61,145,.08)]">{footer}</footer>
        </aside>
      </div>
    </div>
  );
}

export function SideSection({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-b border-line-soft p-3">
      <div className="flex items-center justify-between"><span className="text-[14px] font-semibold text-ink">{title}</span>{hint && <span className="kbd text-ink-soft">{hint}</span>}</div>
      {children}
    </section>
  );
}
