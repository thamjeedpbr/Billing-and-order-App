"use client";
import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

type Tab = { value: string; label: string; count?: number; href: string };

/**
 * Phone orders board: one tab per stage — New · Preparing · Ready · Done (docs/modules/sales-orders.md §Phone board).
 * Opening the board with no tab chosen goes to New when an order waits there, else Ready, else Preparing.
 */
export function BoardTabs({ status, tabs }: { status: string; tabs: Tab[] }) {
  const router = useRouter();
  useEffect(() => {
    if ((status !== "active" && status !== "ready") || !window.matchMedia("(max-width: 639px)").matches) return;
    const has = (v: string) => tabs.find((t) => t.value === v && t.count);
    // the desktop's "Ready" is unbilled orders only; the phone's tab also holds billed ones waiting to be handed over
    const first = status === "ready" ? tabs.find((t) => t.value === "handover") : has("new") ?? has("handover") ?? has("preparing") ?? tabs[0];
    if (first) router.replace(first.href, { scroll: false });
  }, [status, tabs, router]);
  return (
    <nav className="-mx-3 mb-2 flex border-b border-line bg-white sm:hidden" aria-label="Order stage">
      {tabs.map((t) => {
        const on = t.value === status;
        return (
          <Link key={t.value} href={t.href} replace scroll={false} prefetch={false} aria-current={on ? "page" : undefined}
            className={`flex flex-1 items-center justify-center gap-1 border-b-[3px] pt-3 pb-2.5 text-[14px] font-semibold ${on ? "border-accent text-accent" : "border-transparent text-ink-soft"}`}>
            {t.label}
            {t.count ? <em className={`grid h-5 min-w-5 place-items-center rounded-full px-1 text-[12px] not-italic ${on ? "bg-accent text-white" : "bg-zebra"}`}>{t.count}</em> : null}
          </Link>
        );
      })}
    </nav>
  );
}
