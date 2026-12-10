"use client";
import Link from "next/link";
import { useContext, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/shell/icons";
import { BottomSheet } from "./phone";
import { CardRow, InCard, type RowAction } from "./RowActions";

export type MenuItem = { label: string; icon: string; href?: string; onClick?: () => void; danger?: boolean };

/** A menu line as a row action (the phone card's buttons take those). */
export const asAction = (m: MenuItem): RowAction => (m.href ? { kind: "link", icon: m.icon, title: m.label, href: m.href, tone: m.danger ? "red" : undefined } : { kind: "button", icon: m.icon, title: m.label, onClick: m.onClick ?? (() => {}), tone: m.danger ? "red" : undefined });

/** "···" dropdown for the less common row actions. Closes on a click outside, Esc, or after picking an item. */
export function MoreMenu({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false); // phones: the choices come up from the bottom, big enough to tap
  const press = () => { if (window.matchMedia("(max-width: 639px)").matches) setSheet(true); else setOpen((o) => !o); };
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const click = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("mousedown", click); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", click); document.removeEventListener("keydown", key); };
  }, [open]);
  const card = useContext(InCard);
  if (!items.length) return null;
  if (card) return <CardRow items={items.map(asAction)} />;
  const item = "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[14px] whitespace-nowrap";
  return (
    // stop the click so the row's "open the bill" handler does not fire for the menu's own padding
    <span ref={ref} className="relative inline-flex" onClick={(e) => e.stopPropagation()}>
      <button type="button" aria-label="More actions" aria-haspopup="menu" aria-expanded={open} onClick={press}
        className={`inline-flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-white text-ink hover:border-[#b9c6d8] hover:bg-zebra ${open ? "bg-zebra" : ""}`}>
        <Icon name="more" className="h-4 w-4" />
      </button>
      {sheet && (
        <BottomSheet title="More" onClose={() => setSheet(false)}>
          <div className="-mx-1 flex flex-col" onClick={() => setSheet(false)}>
            {items.map((it) => {
              const cls = `flex h-[52px] w-full items-center gap-3.5 rounded-lg px-2 text-left text-[16px] font-medium active:bg-zebra ${it.danger ? "text-stop" : "text-ink"}`;
              const ic = <Icon name={it.icon} className={`h-[22px] w-[22px] ${it.danger ? "" : "text-accent"}`} />;
              return it.href ? <Link key={it.label} prefetch={false} href={it.href} className={cls}>{ic}{it.label}</Link> : <button key={it.label} type="button" onClick={it.onClick} className={cls}>{ic}{it.label}</button>;
            })}
          </div>
        </BottomSheet>
      )}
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
