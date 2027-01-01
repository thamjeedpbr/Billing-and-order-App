"use client";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { Icon } from "@/components/shell/icons";

type Screen = { href: string; label: string; icon: string; group: string };

/**
 * Classic POS top band, left: "Screens" — every other screen this user may open (their roles decide), grouped as in
 * the menu, and Sign out. Each of those screens has "Back to POS" in its top band (AppShell).
 */
export function ScreensMenu({ screens, locationName, print, onPrint, preview, onPreview, printerLabel, onPrinter, onSignOut }: { screens: Screen[]; locationName: string;
  /** "Print the receipt after each bill" on this device, and its switch. */
  print?: boolean; onPrint?: (on: boolean) => void;
  /** …and whether the receipt is shown first (print on a tap) or goes straight to the printer. */
  preview?: boolean; onPreview?: (on: boolean) => void;
  /** "Printer for this counter": which one now, and the panel to change it. */
  printerLabel?: string; onPrinter?: () => void;
  /** false = the POS asks about the open register first */
  onSignOut?: () => boolean }) {
  const ref = useRef<HTMLDetailsElement>(null);
  // close when clicking anywhere else
  useEffect(() => {
    const onDown = (e: MouseEvent) => { if (ref.current?.open && !ref.current.contains(e.target as Node)) ref.current.open = false; };
    document.addEventListener("mousedown", onDown); return () => document.removeEventListener("mousedown", onDown);
  }, []);
  const groups = [...new Set(screens.map((s) => s.group))];
  return (
    <details ref={ref} className="relative shrink-0">
      <summary className="inline-flex h-9 cursor-pointer list-none items-center gap-1.5 rounded-lg bg-white/10 px-3 text-[14px] font-semibold text-white hover:bg-white/15 [&::-webkit-details-marker]:hidden" title={locationName ? `Screens · ${locationName}` : "Screens"}>
        <Icon name="menu" className="h-[18px] w-[18px]" />
        <span className="hidden sm:inline">Screens</span>
      </summary>
      <div className="absolute left-0 top-11 z-[200] max-h-[70vh] w-64 overflow-auto rounded-lg border border-line bg-white py-1 text-ink shadow-[var(--shadow)]">
        {groups.map((g) => (
          <div key={g} className="py-1">
            <div className="px-3 pb-0.5 text-[11px] font-semibold uppercase tracking-wide text-ink-soft">{g}</div>
            {screens.filter((s) => s.group === g).map((s) => (
              <Link key={s.href} href={s.href} onClick={() => { try { sessionStorage.setItem("pos_return", "1"); } catch {} }} className="flex items-center gap-2 px-3 py-1.5 text-[14px] hover:bg-sel">
                <Icon name={s.icon} className="h-4 w-4 text-ink-soft" />{s.label}
              </Link>
            ))}
          </div>
        ))}
        {onPrint && (
          <label className="flex cursor-pointer items-start gap-2 border-t border-line-soft px-3 py-2 text-[14px] hover:bg-sel">
            <input type="checkbox" checked={print !== false} onChange={(e) => onPrint(e.target.checked)} className="mt-0.5 h-4 w-4 accent-accent" />
            <span className="leading-tight">Print the receipt<span className="block text-[12.5px] text-ink-soft">After each bill, on this device</span></span>
          </label>
        )}
        {onPrint && onPreview && print !== false && (
          <label className="flex cursor-pointer items-start gap-2 px-3 py-2 text-[14px] hover:bg-sel">
            <input type="checkbox" checked={!!preview} onChange={(e) => onPreview(e.target.checked)} className="mt-0.5 h-4 w-4 accent-accent" />
            <span className="leading-tight">Show print preview<span className="block text-[12.5px] text-ink-soft">See the receipt first, then Print. Off: prints straight away</span></span>
          </label>
        )}
        {onPrinter && (
          <button type="button" onClick={() => { if (ref.current) ref.current.open = false; onPrinter(); }} className="flex w-full items-start gap-2 border-t border-line-soft px-3 py-2 text-left text-[14px] hover:bg-sel">
            <Icon name="print" className="mt-0.5 h-4 w-4 shrink-0 text-ink-soft" />
            <span className="min-w-0 leading-tight">Printer for this counter<span className="block truncate text-[12.5px] text-ink-soft">{printerLabel}</span></span>
          </button>
        )}
        <div className="border-t border-line-soft py-1">
          <a href="/logout" onClick={(e) => { if (onSignOut && !onSignOut()) { e.preventDefault(); if (ref.current) ref.current.open = false; } }} className="flex items-center gap-2 px-3 py-1.5 text-[14px] font-semibold hover:bg-sel">Sign out</a>
        </div>
      </div>
    </details>
  );
}
