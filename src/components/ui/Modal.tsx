"use client";
import { useEffect, type ReactNode } from "react";

/** Centered modal sheet for short forms (payments, pickers). Esc closes; click on the backdrop closes. */
export function Modal({ title, children, onClose, width = "w-[520px]" }: { title: ReactNode; children: ReactNode; onClose: () => void; width?: string }) {
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }; window.addEventListener("keydown", k, true); return () => window.removeEventListener("keydown", k, true); }, [onClose]);
  return (
    <div className="fixed inset-0 z-[150] flex items-center justify-center bg-title/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`${width} max-h-[92vh] max-w-full overflow-auto rounded-lg border border-line bg-white shadow-[0_16px_48px_rgba(16,24,40,.3)]`}>
        <header className="flex h-10 items-center justify-between border-b border-line-soft px-4 text-[14px] font-semibold">{title}<button onClick={onClose} className="rounded px-1.5 text-ink-soft hover:bg-zebra" aria-label="Close">✕</button></header>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}
