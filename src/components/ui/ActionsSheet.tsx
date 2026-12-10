"use client";
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Phones: the ⋯ button of a record and the sheet it opens, holding the record's other actions (docs/mockups/phone.html,
 * screen 8). The actions are the same components the desktop toolbar shows; here they stack full width. The sheet stays
 * open while one of them opens its own dialog (cancel, merge…), so that dialog isn't unmounted with it.
 */
export function ActionsSheet({ title, children, className }: { title: ReactNode; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("dialog[open]")) { e.stopPropagation(); setOpen(false); } };
    window.addEventListener("keydown", k, true); return () => window.removeEventListener("keydown", k, true);
  }, [open]);
  return (<>
    <button type="button" onClick={() => setOpen(true)} aria-label="More actions" aria-haspopup="dialog" aria-expanded={open}
      className={className ?? "grid h-11 w-11 place-items-center rounded-lg text-white active:bg-white/15"}>
      <svg viewBox="0 0 24 24" fill="currentColor" className="h-6 w-6"><circle cx="12" cy="5" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="12" cy="19" r="1.7" /></svg>
    </button>
    {open && createPortal(
      <div className="fixed inset-0 z-[140] flex items-end bg-title/40" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }} role="dialog" aria-modal="true">
        <div className="max-h-[85dvh] w-full overflow-auto rounded-t-[18px] bg-white text-ink pb-[max(1rem,env(safe-area-inset-bottom))] animate-[sheet-up_.18s_ease-out]">
          <div className="mx-auto mt-2 h-[5px] w-10 rounded-full bg-line" aria-hidden />
          <header className="flex h-12 items-center justify-between border-b border-line-soft px-4 text-[17px] font-semibold">
            {title}
            <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="-mr-2 grid h-10 w-10 place-items-center rounded-md text-ink-soft">✕</button>
          </header>
          {/* every action full width, tall, text on the left — whatever component it is (button, link, split button) */}
          <div className="flex flex-col gap-2 p-3 [&>*]:w-full [&_a]:!h-12 [&_a]:!w-full [&_a]:!justify-start [&_a]:!text-[15px] [&_button]:!h-12 [&_button]:!text-[15px] [&>button]:!w-full [&>button]:!justify-start [&>span]:flex [&>span>button:first-child]:flex-1 [&>span>button:first-child]:!justify-start">
            {children}
          </div>
        </div>
      </div>, document.body)}
  </>);
}
