"use client";
import { useEffect } from "react";

/** Centred white sheet (radius 10px) for the counter screen: Esc and a tap outside close it. */
export function Sheet({
  title,
  children,
  onClose,
  width = "w-[520px]",
  zIndex = "z-[150]",
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  width?: string;
  zIndex?: string;
}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [onClose]);
  return (
    <div
      className={`fixed inset-0 ${zIndex} flex items-center justify-center bg-title/40 p-4`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`${width} max-h-[92vh] max-w-full overflow-auto rounded-[10px] border border-line bg-white text-[14px] text-ink shadow-[0_24px_48px_rgba(11,61,145,.28)]`}>
        <header className="flex h-11 items-center justify-between border-b border-line-soft px-4 text-[15px] font-semibold">
          {title}
          <button type="button" onClick={onClose} aria-label="Close" className="-mr-1.5 grid h-8 w-8 place-items-center rounded-md text-ink-soft hover:bg-zebra hover:text-ink">✕</button>
        </header>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}
