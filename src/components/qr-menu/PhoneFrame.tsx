"use client";
import { forwardRef, type ReactNode } from "react";

/** A phone-sized window (360 px, a small phone) around the menu's preview. */
export const PhoneFrame = forwardRef<HTMLDivElement, { children: ReactNode; note?: string }>(function PhoneFrame({ children, note }, ref) {
  return (
    <div className="mx-auto w-[376px] max-w-full lg:sticky lg:top-2">
      <div className="overflow-hidden rounded-[26px] border-8 border-title bg-white"><div ref={ref} className="h-[min(660px,calc(100vh-190px))] min-h-[420px]">{children}</div></div>
      {note && <p className="mt-2 text-center text-[12.5px] text-ink-soft">{note}</p>}
    </div>
  );
});
