"use client";
import { useLayoutEffect, useRef, type ReactNode } from "react";

/** Shrinks what is inside so the sheet around it stays on one page (`mm` high) — never below 60 %, where it stops being readable. Runs before the print dialog opens. */
export function FitOnePage({ mm, children }: { mm: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current, sheet = el?.closest<HTMLElement>(".a4");
    if (!el || !sheet) return;
    const fit = () => {
      el.style.zoom = "1";
      const page = (mm * 96) / 25.4 - 2;
      for (let z = 0.95; sheet.scrollHeight > page && z >= 0.6; z -= 0.05) el.style.zoom = String(z);
    };
    fit();
    // a logo or the customer's signature that loads later changes the height
    const imgs = [...sheet.querySelectorAll("img")].filter((i) => !i.complete);
    imgs.forEach((i) => i.addEventListener("load", fit));
    return () => imgs.forEach((i) => i.removeEventListener("load", fit));
  }, [mm]);
  return <div ref={ref}>{children}</div>;
}
