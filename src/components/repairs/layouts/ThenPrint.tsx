"use client";
import { useEffect } from "react";
import { APP_PRINTED, desktop } from "@/lib/desktop";

/**
 * After the job card, the sticker (New job with both ticked): once this page has printed it goes on to the next print
 * page. One window for both, because a browser blocks a second one opened by itself. On a phone or tablet the print
 * screen reports "done" too early, so there it is the button only.
 */
export function ThenPrint({ href, label }: { href: string; label: string }) {
  useEffect(() => {
    if (window.matchMedia("(pointer: coarse)").matches) return;
    const go = () => window.location.assign(href);
    const ev = desktop() ? APP_PRINTED : "afterprint";
    window.addEventListener(ev, go, { once: true });
    return () => window.removeEventListener(ev, go);
  }, [href]);
  return <div className="no-print my-3 flex justify-center"><a href={href} className="rounded-lg bg-[#2563eb] px-4 py-2 text-[14px] font-semibold text-white">Next: {label}</a></div>;
}
