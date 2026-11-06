"use client";
import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

type Tab = { value: string; label: string; count?: number; href: string };

/**
 * Phone orders board: the tablet's columns become tabs — Waiting · Cutting · Ready · Done.
 * Opening the board with no tab chosen jumps to Ready when something is ready, else the first tab with orders.
 */
export function BoardTabs({ status, tabs }: { status: string; tabs: Tab[] }) {
  const router = useRouter();
  useEffect(() => {
    if (status !== "active" || !window.matchMedia("(max-width: 639px)").matches) return;
    const ready = tabs.find((t) => t.value === "handover" && t.count);
    const first = ready ?? tabs.find((t) => t.count);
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
