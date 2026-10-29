"use client";
import { useEffect } from "react";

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
      <div className={`${width} max-h-[92vh] overflow-auto rounded-lg border border-line bg-white shadow-[0_16px_48px_rgba(16,24,40,.3)]`}>
        <header className="flex h-10 items-center justify-between border-b border-line-soft px-4 text-[14px] font-semibold">
          {title}
          <button onClick={onClose} className="rounded px-1.5 text-ink-soft hover:bg-zebra">✕</button>
        </header>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}

