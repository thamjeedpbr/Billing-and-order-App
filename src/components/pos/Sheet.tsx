"use client";
import { useEffect } from "react";

/** Centred white sheet (radius 10px) for the counter screen; slides up from the bottom on phones. Esc and a tap outside close it. */
export function Sheet({
  title,
  children,
  onClose,
  width = "w-[520px]",
  zIndex = "z-[150]",
  headerExtra,
}: {
  title: string;
  /** Shown in the header between the title and ✕ (e.g. a picker's tabs); on phones it takes the title's place. */
  headerExtra?: React.ReactNode;
  children: React.ReactNode;
  onClose: () => void;
  width?: string;
  zIndex?: string;
}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      // Escape closes an open country-code list first (components/phone/CountryCodeList)
      // ...and a modal opened over the sheet (Modal `top`) closes itself first
      if (e.key === "Escape" && !document.querySelector("[data-country-list], [data-modal-top]")) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [onClose]);
  return (
    <div
      className={`fixed inset-0 ${zIndex} flex items-center justify-center bg-title/40 p-4 max-sm:items-end max-sm:p-0`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`${width} max-h-[92vh] max-w-full overflow-auto rounded-[10px] border border-line bg-white text-[14px] text-ink shadow-[0_24px_48px_rgba(11,61,145,.28)] max-sm:!w-full max-sm:max-h-[94dvh] max-sm:rounded-b-none max-sm:rounded-t-[18px] max-sm:border-0 max-sm:animate-[sheet-up_.18s_ease-out]`}>
        <div className="mx-auto mt-2 h-[5px] w-10 rounded-full bg-line sm:hidden" aria-hidden />
        <header className="sticky top-0 z-[1] flex h-11 items-center justify-between border-b border-line-soft bg-white px-4 text-[15px] font-semibold max-sm:h-12 max-sm:text-[17px]">
          <span className={`min-w-0 truncate ${headerExtra ? "max-sm:hidden" : ""}`}>{title}</span>
          {headerExtra && <div className="ml-3 flex min-w-0 flex-1 justify-end max-sm:ml-0 max-sm:justify-start">{headerExtra}</div>}
          <button type="button" onClick={onClose} aria-label="Close" className="-mr-1.5 ml-2 grid h-8 w-8 shrink-0 place-items-center rounded-md text-ink-soft hover:bg-zebra hover:text-ink">✕</button>
        </header>
        <div className="p-4 max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]">{children}</div>
      </div>
    </div>
  );
}
