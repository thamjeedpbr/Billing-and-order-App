"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "@/components/shell/icons";

/** Pages opened from Settings that live outside /settings and are reached only from there. */
const FROM_SETTINGS = ["/products/units", "/products/brands", "/products/categories", "/products/attributes", "/products/warranties", "/contacts/groups", "/payments/account-types"];

/**
 * "‹ Settings" / "‹ Reports" / "‹ Staff" in the page header: every page under Settings goes back to the Settings list, every
 * report (`/reports/<slug>`) back to the Reports list (Esc too). A link, not history back — a report's filters are in the URL,
 * so the browser's Back would step through each filter change first.
 */
export type BackTo = { href: string; label: string };

/** Where "back" goes from this page (see SectionBack), or null on a top-level page. */
export function useBackTo(back?: BackTo | null) {
  const path = usePathname();
  const under = (p: string) => path === p || path.startsWith(`${p}/`);
  return back !== undefined ? (back && { ...back, esc: path.startsWith("/reports/") }) : path.startsWith("/settings/") || FROM_SETTINGS.some(under) ? { href: "/settings", label: "Settings", esc: false }
    : /^\/reports\/[^/]+$/.test(path) ? { href: "/reports", label: "Reports", esc: true }
    // HR settings (paper / benefit / leave types, holidays, end of service) are reached from the Staff page
    : under("/staff/settings") ? { href: "/staff", label: "Staff", esc: false } : null;
}

/** `back` (from the page, which knows the session) wins over the path rules; `null` shows none. */
export function SectionBack({ back }: { back?: BackTo | null }) {
  const to = useBackTo(back);
  if (!to) return null;
  return (
    <Link href={to.href} data-hotkey={to.esc ? "cancel" : undefined} className="-ml-1 flex shrink-0 items-center gap-0.5 self-center rounded-md py-1 pr-1.5 text-[13px] font-medium text-ink-soft hover:bg-sel hover:text-ink" title={`Back to ${to.label}${to.esc ? " (Esc)" : ""}`}>
      <Icon name="back" className="h-[18px] w-[18px]" />{to.label}
    </Link>
  );
}
