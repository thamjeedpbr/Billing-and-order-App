"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

type Item = { href: string; label: string; hint?: string; count?: boolean; exact?: boolean };
type Entry = Item | { label: string; items: Item[] };

/** The Super admin menu (docs/29 §7): a few top items, related screens grouped under a drop-down. */
const MENU: Entry[] = [
  { href: "/admin", label: "Dashboard", exact: true },
  { label: "Customers", items: [
    { href: "/admin/businesses", label: "Businesses", hint: "Every business, its plan and payments", count: true },
    { href: "/admin/plans", label: "Plans", hint: "What each plan includes and costs" },
    { href: "/admin/payments", label: "Payments", hint: "Payments recorded by hand" },
    { href: "/admin/payroll-rules", label: "Payroll rules", hint: "Standard PF, ESI, GOSI … by country" },
  ] },
  { label: "Devices & connections", items: [
    { href: "/admin/pcs", label: "PCs & keys", hint: "Desktop PCs and activation keys" },
    { href: "/admin/ai", label: "AI assistants", hint: "Assistants connected to businesses" },
    { href: "/admin/whatsapp", label: "WhatsApp", hint: "Numbers connected for businesses" },
    { href: "/admin/zatca", label: "ZATCA", hint: "Saudi e-invoicing: devices, bills and certificates" },
    { href: "/admin/einvoicing", label: "E-invoicing (UAE)", hint: "Providers, our accounts, each UAE company's choice" },
    { href: "/admin/google-drive", label: "Google Drive backups", hint: "Let shop PCs copy their backups to Google Drive" },
    { href: "/admin/integrations", label: "Integrations", hint: "Payment, messaging and other services" },
  ] },
  { label: "Databases", items: [
    { href: "/admin/databases", label: "Databases", hint: "Every business's main and log database", exact: true },
    { href: "/admin/databases/platform-log", label: "Platform log database", hint: "Where super admin actions are logged" },
    { href: "/admin/storage", label: "Storage", hint: "Where files and pictures are kept" },
    { href: "/admin/updates", label: "Updates", hint: "New versions of the app" },
    { href: "/admin/server", label: "Server", hint: "CPU, memory, disks, the app's copies and the job queue" },
  ] },
  { href: "/admin/activity", label: "System log" },
  { href: "/admin/guide/database", label: "Guide" },
];

const isOn = (path: string, i: Item) => (i.exact ? path === i.href : path === i.href || path.startsWith(`${i.href}/`));

/** Super admin top band: the grouped menu, plus F2 (new business) and F3 (search) like the rest of the app. */
export function AdminNav({ businesses, due, databases = 0 }: { businesses: number; due: number; databases?: number }) {
  const path = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState<string | null>(null);
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape" && open) { setOpen(null); return; }
      if (e.key === "F3") { const s = document.querySelector<HTMLInputElement>('[data-hotkey="search"]'); if (s) { e.preventDefault(); s.focus(); s.select(); } }
      else if (e.key === "F2") { e.preventDefault(); router.push("/admin/businesses/new"); }
    };
    const away = (e: MouseEvent) => { if (open && !nav.current?.contains(e.target as Node)) setOpen(null); };
    window.addEventListener("keydown", k);
    window.addEventListener("mousedown", away);
    return () => { window.removeEventListener("keydown", k); window.removeEventListener("mousedown", away); };
  }, [router, open]);
  // a new page closes the open menu (adjusted while rendering, not from an effect)
  const [seenPath, setSeenPath] = useState(path);
  if (seenPath !== path) { setSeenPath(path); setOpen(null); }

  const badges = (i: Item) => i.count && (
    <>
      <span className="grid h-[19px] min-w-5 place-items-center rounded-full bg-brand-soft px-1.5 text-[12px] font-semibold text-brand">{businesses}</span>
      {due > 0 && <span title="Payment due" className="grid h-[19px] min-w-5 place-items-center rounded-full bg-stop px-1.5 text-[12px] font-semibold text-white">{due}</span>}
    </>
  );
  const top = (on: boolean) => `flex shrink-0 items-center gap-1.5 px-3 text-[14px] font-medium ${on ? "text-white shadow-[inset_0_-3px_0_#fff]" : "text-white/80 hover:bg-white/10 hover:text-white"}`;

  return (
    <nav ref={nav} className="flex min-w-0 items-stretch">
      {MENU.map((e) => {
        if ("href" in e) return <Link key={e.href} href={e.href} className={top(isOn(path, e))}>{e.label}</Link>;
        const on = e.items.some((i) => isOn(path, i));
        const shown = open === e.label;
        const counted = e.items.some((i) => i.count);
        return (
          <div key={e.label} className="relative flex">
            <button type="button" aria-expanded={shown} aria-haspopup="menu" className={`${top(on)} ${shown ? "bg-white/10 text-white" : ""}`}
              onClick={() => setOpen(shown ? null : e.label)}
              onKeyDown={(k) => { if (k.key === "ArrowDown") { k.preventDefault(); setOpen(e.label); requestAnimationFrame(() => nav.current?.querySelector<HTMLAnchorElement>(`[data-menu="${e.label}"] a`)?.focus()); } }}>
              {e.label}
              {counted && <span className="grid h-[19px] min-w-5 place-items-center rounded-full bg-white/20 px-1.5 text-[12px] font-semibold">{businesses}</span>}
              {counted && due > 0 && <span title="Payment due" className="grid h-[19px] min-w-5 place-items-center rounded-full bg-stop px-1.5 text-[12px] font-semibold">{due}</span>}
              {e.label === "Databases" && databases > 0 && <span title="Getting full or needing attention" className="grid h-[19px] min-w-5 place-items-center rounded-full bg-stop px-1.5 text-[12px] font-semibold">{databases}</span>}
              <svg viewBox="0 0 12 12" className={`h-3 w-3 transition-transform ${shown ? "rotate-180" : ""}`} aria-hidden><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
            </button>
            {shown && (
              <div role="menu" data-menu={e.label} className="absolute left-0 top-full z-40 mt-1 w-72 rounded-lg border border-line bg-white p-1 text-ink shadow-[0_16px_40px_rgba(11,61,145,.2)]"
                onKeyDown={(k) => {
                  if (k.key !== "ArrowDown" && k.key !== "ArrowUp") return;
                  k.preventDefault();
                  const links = [...(k.currentTarget.querySelectorAll<HTMLAnchorElement>("a"))];
                  const at = links.indexOf(document.activeElement as HTMLAnchorElement);
                  links[(at + (k.key === "ArrowDown" ? 1 : links.length - 1)) % links.length]?.focus();
                }}>
                {e.items.map((i) => (
                  <Link key={i.href} href={i.href} role="menuitem" className={`flex items-start gap-2 rounded-md px-3 py-2 focus:bg-sel focus:outline-none hover:bg-sel ${isOn(path, i) ? "bg-brand-soft" : ""}`}>
                    <span className="min-w-0 flex-1">
                      <b className={`block text-[13.5px] ${isOn(path, i) ? "text-brand" : ""}`}>{i.label}</b>
                      {i.hint && <span className="block text-[12px] text-ink-soft">{i.hint}</span>}
                    </span>
                    {badges(i)}
                  </Link>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );
}
