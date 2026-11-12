"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/shell/icons";

export type MenuItem = { label: string; icon: string; href?: string; onClick?: () => void; danger?: boolean };

/** "···" dropdown for the less common row actions. Closes on a click outside, Esc, or after picking an item. */
export function MoreMenu({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const click = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("mousedown", click); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", click); document.removeEventListener("keydown", key); };
  }, [open]);
  if (!items.length) return null;
  const item = "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[14px] whitespace-nowrap";
  return (
    // stop the click so the row's "open the bill" handler does not fire for the menu's own padding
    <span ref={ref} className="relative inline-flex" onClick={(e) => e.stopPropagation()}>
      <button type="button" aria-label="More actions" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        className={`inline-flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-white text-ink hover:border-[#b9c6d8] hover:bg-zebra ${open ? "bg-zebra" : ""}`}>
        <Icon name="more" className="h-4 w-4" />
      </button>
      {open && (
        <div role="menu" className="menu menu-right !min-w-44 !rounded-lg text-ink" onClick={() => setOpen(false)}>
          {items.map((it) => it.href
            ? <Link key={it.label} role="menuitem" prefetch={false} href={it.href} className={`${item} ${it.danger ? "!text-stop hover:!bg-stop-soft" : "!text-ink hover:!bg-brand-soft hover:!text-accent-2"} !justify-start !gap-2`}><Icon name={it.icon} className="h-4 w-4 text-ink-soft" />{it.label}</Link>
            : <button key={it.label} role="menuitem" type="button" onClick={it.onClick} className={`${item} ${it.danger ? "text-stop hover:bg-stop-soft" : "text-ink hover:bg-brand-soft hover:text-accent-2"}`}><Icon name={it.icon} className={`h-4 w-4 ${it.danger ? "" : "text-ink-soft"}`} />{it.label}</button>)}
        </div>
      )}
    </span>
  );
}
