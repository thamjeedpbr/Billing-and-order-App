"use client";
import { useRef, type ReactNode } from "react";
import { CameraScan } from "./CameraScan";

/** A list's search box with a camera scan beside it: what is scanned goes into the box and searches at once. */
export function ScanSearch({ children, title = "Scan a barcode" }: { children: ReactNode; title?: string }) {
  const box = useRef<HTMLSpanElement>(null);
  return (
    <span ref={box} className="flex items-center gap-1 max-sm:w-full [&>div]:min-w-0 max-sm:[&>div]:flex-1">
      {children}
      <CameraScan label="" title={title} onScan={(v) => { const el = box.current?.querySelector<HTMLInputElement>("input[data-hotkey=search]"); if (!el) return; el.value = v; el.form?.requestSubmit(); }} />
    </span>
  );
}
