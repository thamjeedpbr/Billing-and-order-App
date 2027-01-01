import Link from "next/link";
import type { ReactNode } from "react";
import { QMark } from "@/components/brand/Logo";

/**
 * Phones: the blue bar at the top of a page (docs/24 §4) — logo or back · title · buttons. While a page shows one, the
 * app's own top band is hidden on phones (globals.css `data-phone-bar`).
 */
export function PhoneBar({ back, title, sub, right, className }: { back?: string | null; title: ReactNode; sub?: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <div data-phone-bar="" className={`flex h-14 items-center gap-2 bg-brand px-2 text-white sm:hidden ${className ?? ""}`}>
      {back
        ? <Link href={back} aria-label="Back" className="grid h-10 w-9 shrink-0 place-items-center rounded-lg active:bg-white/15"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-6 w-6"><path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5 8.25 12l7.5-7.5" /></svg></Link>
        : <Link href="/dashboard" aria-label="Home" className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-white"><QMark className="h-6 w-6" /></Link>}
      <div className={`min-w-0 flex-1 leading-tight ${back ? "" : "text-center"}`}>
        <div className="truncate text-[18px] font-semibold">{title}</div>
        {sub && <div className="truncate text-[12.5px] text-white/75 [&_a]:!text-inherit">{sub}</div>}
      </div>
      <div className="flex shrink-0 items-center justify-end gap-1.5 empty:w-9">{right}</div>
    </div>
  );
}
