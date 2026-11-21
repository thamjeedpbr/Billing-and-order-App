"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";

const TABS = [
  { href: "/admin", label: "Dashboard", exact: true },
  { href: "/admin/businesses", label: "Businesses", count: true },
  { href: "/admin/plans", label: "Plans" },
  { href: "/admin/payments", label: "Payments" },
  { href: "/admin/pcs", label: "PCs & keys" },
  { href: "/admin/ai", label: "AI assistants" },
  { href: "/admin/integrations", label: "Integrations" },
  { href: "/admin/updates", label: "Updates" },
  { href: "/admin/activity", label: "Activity" },
  { href: "/admin/guide/database", label: "Guide" },
];

/** Super admin top band: the section tabs, plus F2 (new business) and F3 (search) like the rest of the app. */
export function AdminNav({ businesses, due }: { businesses: number; due: number }) {
  const path = usePathname();
  const router = useRouter();
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "F3") { const s = document.querySelector<HTMLInputElement>('[data-hotkey="search"]'); if (s) { e.preventDefault(); s.focus(); s.select(); } }
      else if (e.key === "F2") { e.preventDefault(); router.push("/admin/businesses/new"); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [router]);
  return (
    <nav className="flex min-w-0 items-stretch overflow-x-auto">
      {TABS.map((t) => {
        const on = t.exact ? path === t.href : path.startsWith(t.href);
        return (
          <Link key={t.href} href={t.href} className={`flex shrink-0 items-center gap-1.5 px-3 text-[14px] font-medium ${on ? "text-white shadow-[inset_0_-3px_0_#fff]" : "text-white/80 hover:bg-white/10 hover:text-white"}`}>
            {t.label}
            {t.count && <span className="grid h-[19px] min-w-5 place-items-center rounded-full bg-white/20 px-1.5 text-[12px] font-semibold">{businesses}</span>}
            {t.count && due > 0 && <span title="Payment due" className="grid h-[19px] min-w-5 place-items-center rounded-full bg-stop px-1.5 text-[12px] font-semibold">{due}</span>}
          </Link>
        );
      })}
    </nav>
  );
}
