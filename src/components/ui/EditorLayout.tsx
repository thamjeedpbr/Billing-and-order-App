"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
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
      <header data-phone-bar="" className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-white px-3 max-sm:sticky max-sm:top-0 max-sm:z-20 max-sm:h-14 max-sm:gap-2 max-sm:border-0 max-sm:bg-brand max-sm:px-2 max-sm:text-white">
        <Link href={backHref} data-hotkey="cancel" className="-ml-1 rounded-md p-1 text-ink-soft hover:bg-sel hover:text-ink max-sm:ml-0 max-sm:p-2 max-sm:!text-white max-sm:hover:bg-transparent" title="Back (Esc)">
          <Icon name="back" className="h-[18px] w-[18px] max-sm:h-6 max-sm:w-6" />
        </Link>
        <div className="min-w-0"><h1 className="truncate text-[17px] font-semibold leading-tight tracking-tight">{title}</h1>{subtitle && <p className="truncate text-[12.5px] leading-tight text-ink-soft max-sm:text-white/75">{subtitle}</p>}</div>
        <span className="flex-1" />
        {actions && <div className="flex items-center gap-2 max-sm:text-ink max-sm:[&_:is(a,button)]:!h-10">{actions}</div>}
        {onMinimise && (
          <button type="button" onClick={() => onMinimise(root.current)} data-hotkey="minimise" title="Keep this open in the dock and go somewhere else (Alt+M)" aria-label="Minimise" className="flex h-[34px] items-center gap-1.5 rounded-lg border border-line bg-white px-2.5 text-[13.5px] font-medium text-ink-soft hover:border-accent hover:text-ink">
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

/**
 * A side section that stays folded until asked for ("More options"), with one grey line saying what is inside.
 * Its fields stay in the form while folded, so the server always receives them. `forceOpen` opens it when one of
 * its fields has a mistake.
 */
export function SideMore({ title = "More options", summary, forceOpen = false, defaultOpen = false, children }: { title?: string; summary?: ReactNode; forceOpen?: boolean; defaultOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  const shown = open || forceOpen;
  return (
    <section className="flex flex-col border-b border-line-soft p-3">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={shown} className="flex w-full items-center justify-between gap-2 text-left text-[14px] font-semibold text-ink max-sm:min-h-11">
        <span>{title}</span>
        <Icon name="chevron" className={`h-4 w-4 shrink-0 text-ink-soft transition-transform ${shown ? "rotate-180" : ""}`} />
      </button>
      {!shown && summary && <p className="mt-0.5 truncate text-[12.5px] text-ink-soft">{summary}</p>}
      <div className={shown ? "mt-2 flex flex-col gap-2" : "hidden"}>{children}</div>
    </section>
  );
}

/** Who, What, Payment: a filled blue check when done, the first open step outlined as "you are here". */
export function Steps({ steps }: { steps: Array<{ label: string; done: boolean }> }) {
  const open = steps.findIndex((s) => !s.done);
  const cur = open === -1 ? steps.length - 1 : open;
  // Alt+1, Alt+2…: jump to that step's part of the form (marked data-step="1"… by the screen)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || !/^Digit[1-9]$/.test(e.code) || document.querySelector("dialog[open], [aria-modal='true']")) return;
      const box = document.querySelector(`[data-step="${e.code.slice(5)}"]`);
      const f = box?.querySelector<HTMLElement>("input:not([type=hidden]):not(:disabled),button:not(:disabled),select:not(:disabled),textarea:not(:disabled)");
      if (f) { e.preventDefault(); f.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <ol className="hidden items-center gap-2 lg:flex" aria-label="Progress">
      {steps.map((s, i) => (
        <li key={s.label} className="flex items-center gap-2" title={`Alt+${i + 1}`}>
          {i > 0 && <span className="h-px w-4 bg-line" aria-hidden />}
          <span className={`flex items-center gap-1.5 text-[13px] ${i === cur ? "font-semibold text-ink" : "text-ink-soft"}`}>
            <i className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold not-italic ${s.done ? "bg-accent text-white" : i === cur ? "border-[1.5px] border-accent text-accent" : "border border-line text-ink-soft"}`}>
              {s.done ? <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" className="h-3 w-3" aria-hidden><path d="m5 10.5 3.2 3L15 6.5" /></svg> : i + 1}
            </i>
            {s.label}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function SideSection({ title, hint, step, children }: { title: string; hint?: string; /** Alt+<step> jumps here (see Steps) */ step?: number; children: ReactNode }) {
  hint ??= step ? `Alt+${step}` : undefined;
  return (
    <section data-step={step} className="flex flex-col gap-2 border-b border-line-soft p-3">
      <div className="flex items-center justify-between"><span className="text-[14px] font-semibold text-ink">{title}</span>{hint && <span className="kbd text-ink-soft">{hint}</span>}</div>
      {children}
    </section>
  );
}
