import Link from "next/link";
import type { ReactNode } from "react";

/**
 * Full-height create/edit workspace (Quikpair SaleCreate pattern):
 * header strip (back · title · hints) → [scrolling main | fixed side panel with sections + footer actions].
 * Wrap in <form className="contents"> so the footer buttons submit the form.
 */
export function EditorLayout({ backHref, title, subtitle, hints, side, footer, children, actions }: {
  backHref: string; title: string; subtitle?: ReactNode; hints?: Array<[string, string]>; side: ReactNode; footer: ReactNode; children: ReactNode; actions?: ReactNode;
}) {
  return (
    <div className="-m-2 flex h-[calc(100%+1rem)] min-h-0 flex-col sm:-m-4 sm:h-[calc(100%+2rem)]">
      <header className="flex h-11 shrink-0 items-center gap-3 border-b border-line bg-white px-3 shadow-[var(--shadow)]">
        <Link href={backHref} data-hotkey="cancel" className="-ml-1 rounded-md p-1 text-ink-soft hover:bg-sel hover:text-ink" title="Back (Esc)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4 w-4"><path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18" /></svg>
        </Link>
        <div className="min-w-0"><h1 className="truncate text-[15px] font-semibold leading-tight tracking-tight">{title}</h1>{subtitle && <p className="text-[11.5px] leading-tight text-ink-soft">{subtitle}</p>}</div>
        <span className="flex-1" />
        {actions && <div className="flex items-center gap-2">{actions}</div>}
        {hints && <span className="hidden gap-3 text-[11px] text-ink-soft xl:flex">{hints.map(([k, l]) => <span key={k}><span className="kbd">{k}</span> {l}</span>)}</span>}
      </header>
      <div className="flex min-h-0 flex-1">
        <section className="min-w-0 flex-1 overflow-auto p-4">{children}</section>
        <aside className="flex w-[360px] shrink-0 flex-col border-l border-line bg-white">
          <div className="min-h-0 flex-1 overflow-auto">{side}</div>
          <footer className="shrink-0 border-t border-line bg-zebra p-3">{footer}</footer>
        </aside>
      </div>
    </div>
  );
}

export function SideSection({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-b border-line-soft p-3">
      <div className="flex items-center justify-between"><span className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">{title}</span>{hint && <span className="kbd">{hint}</span>}</div>
      {children}
    </section>
  );
}
