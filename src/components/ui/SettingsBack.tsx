"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "@/components/shell/icons";

/** Pages opened from Settings that live outside /settings and are reached only from there. */
const FROM_SETTINGS = ["/products/units", "/products/brands", "/products/categories", "/products/attributes", "/products/warranties", "/contacts/groups", "/payments/account-types"];

/** "‹ Settings" in the page header of every page under Settings, back to the Settings list. */
export function SettingsBack() {
  const path = usePathname();
  const under = (p: string) => path === p || path.startsWith(`${p}/`);
  if (!(path.startsWith("/settings/") || FROM_SETTINGS.some(under))) return null;
  return (
    <Link href="/settings" className="-ml-1 flex shrink-0 items-center gap-0.5 self-center rounded-md py-1 pr-1.5 text-[13px] font-medium text-ink-soft hover:bg-sel hover:text-ink" title="Back to Settings">
      <Icon name="back" className="h-[18px] w-[18px]" />Settings
    </Link>
  );
}
