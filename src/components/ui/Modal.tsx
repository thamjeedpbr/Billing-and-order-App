"use client";
import { useEffect, type ReactNode } from "react";

/** Centered modal sheet for short forms (payments, pickers); a bottom sheet on phones. Esc closes; click on the backdrop closes. */
export function Modal({ title, children, onClose, width = "w-[520px]", top = false }: { title: ReactNode; children: ReactNode; onClose: () => void; width?: string;
  /** opened over a counter-screen Sheet (z-160): sits above it, and the Sheet leaves Esc to this modal (`data-modal-top`) */
  top?: boolean }) {
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector(top ? "[data-country-list]" : "[data-country-list], [data-modal-top]")) { e.stopPropagation(); onClose(); } }; window.addEventListener("keydown", k, true); return () => window.removeEventListener("keydown", k, true); }, [onClose]);
  return (
    <div data-modal-top={top || undefined} className={`fixed inset-0 ${top ? "z-[170]" : "z-[150]"} flex items-center justify-center bg-title/40 p-4 max-sm:items-end max-sm:p-0`} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" className={`${width} max-h-[92vh] max-w-full overflow-auto rounded-lg border border-line bg-white shadow-[0_16px_48px_rgba(16,24,40,.3)] max-sm:!w-full max-sm:max-h-[92dvh] max-sm:rounded-b-none max-sm:rounded-t-[18px] max-sm:border-0 max-sm:animate-[sheet-up_.18s_ease-out]`}>
        <div className="mx-auto mt-2 h-[5px] w-10 rounded-full bg-line sm:hidden" aria-hidden />
        <header className="sticky top-0 z-[1] flex h-10 items-center justify-between border-b border-line-soft bg-white px-4 text-[14px] font-semibold max-sm:h-12 max-sm:text-[17px]">{title}<button onClick={onClose} className="rounded px-1.5 text-ink-soft hover:bg-zebra max-sm:grid max-sm:h-10 max-sm:w-10 max-sm:place-items-center max-sm:-mr-2" aria-label="Close">✕</button></header>
        <div className="phone-form p-4 max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]">{children}</div>
      </div>
    </div>
  );
}
