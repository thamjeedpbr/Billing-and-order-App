"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { NavGroup } from "./nav";

type Props = { nav: NavGroup[]; business: string; location: string; user: string; roles: string; signOut: () => Promise<void>; children: React.ReactNode };

/** Desktop-style window: title bar → menu bar → [sidebar | work area] → status bar. */
export function AppShell({ nav, business, location, user, roles, signOut, children }: Props) {
  const path = usePathname();
  const [sidebar, setSidebar] = useState(true);
  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <div className="flex h-8 shrink-0 items-center gap-3 bg-brand px-3 text-white">
        <span className="font-bold tracking-wide">Billing &amp; Order</span>
        <span className="text-white/60">|</span>
        <span className="truncate">{business}</span>
        <span className="text-white/60">▸</span>
        <span className="truncate text-white/90">{location}</span>
        <Clock className="ml-auto text-white/80 tabular-nums" />
      </div>
      <MenuBar nav={nav} onToggleSidebar={() => setSidebar((s) => !s)} signOut={signOut} />
      <div className="flex min-h-0 flex-1">
        {sidebar && <Sidebar nav={nav} path={path} />}
        <main className="min-w-0 flex-1 overflow-auto p-4">{children}</main>
      </div>
      <div className="flex h-6 shrink-0 items-center gap-4 border-t border-line bg-[#f1f4f8] px-3 text-[11.5px] text-ink-soft">
        <span><b className="text-ink">{user}</b> · {roles}</span>
        <span>{location}</span>
        <span className="ml-auto flex gap-3"><Hint k="F2">New</Hint><Hint k="F3">Search</Hint><Hint k="Ctrl+S">Save</Hint><Hint k="Esc">Cancel</Hint></span>
      </div>
      <Hotkeys />
    </div>
  );
}

function Hint({ k, children }: { k: string; children: React.ReactNode }) { return <span><span className="kbd">{k}</span> {children}</span>; }

function MenuBar({ nav, onToggleSidebar, signOut }: { nav: NavGroup[]; onToggleSidebar: () => void; signOut: () => Promise<void> }) {
  const [open, setOpen] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(null); };
    document.addEventListener("mousedown", close); return () => document.removeEventListener("mousedown", close);
  }, []);
  return (
    <div ref={ref} className="flex h-7 shrink-0 items-stretch border-b border-line bg-[#f7f9fb] px-1 select-none">
      <button onClick={onToggleSidebar} title="Toggle sidebar" className="px-2 text-ink-soft hover:bg-sel">☰</button>
      {nav.map((g) => (
        <div key={g.title} className="relative">
          <button onClick={() => setOpen(open === g.title ? null : g.title)} onMouseEnter={() => open && setOpen(g.title)}
            className={`h-full px-3 ${open === g.title ? "bg-brand text-white" : "hover:bg-sel"}`}>{g.title}</button>
          {open === g.title && (
            <div className="menu" onClick={() => setOpen(null)}>
              {g.items.map((i) => i.soon ? <span key={i.href}>{i.label}<em className="not-italic text-[10px]">soon</em></span>
                : <Link key={i.href} href={i.href}>{i.label}{i.hotkey && <span className="kbd">{i.hotkey}</span>}</Link>)}
            </div>
          )}
        </div>
      ))}
      <form action={signOut} className="ml-auto flex"><button className="px-3 text-ink-soft hover:bg-sel">Sign out</button></form>
    </div>
  );
}

function Sidebar({ nav, path }: { nav: NavGroup[]; path: string }) {
  return (
    <aside className="w-52 shrink-0 overflow-auto border-r border-line bg-[#f7f9fb] py-1 text-[12.5px]">
      {nav.map((g) => (
        <div key={g.title} className="mb-1">
          <div className="px-3 pt-2 pb-0.5 text-[10.5px] font-bold uppercase tracking-wider text-ink-soft">{g.title}</div>
          {g.items.map((i) => {
            const active = path === i.href || (i.href !== "/settings" && path.startsWith(i.href + "/"));
            return i.soon
              ? <div key={i.href} className="px-5 py-1 text-[#9aa5b1]" title="Coming soon">{i.label}</div>
              : <Link key={i.href} href={i.href} className={`block border-l-2 px-5 py-1 ${active ? "border-brand-2 bg-sel font-semibold text-brand" : "border-transparent hover:bg-[#e9eef4]"}`}>{i.label}</Link>;
          })}
        </div>
      ))}
    </aside>
  );
}

function Clock({ className }: { className?: string }) {
  const [now, setNow] = useState<string>("");
  useEffect(() => {
    const tick = () => setNow(new Date().toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }));
    tick(); const t = setInterval(tick, 15000); return () => clearInterval(t);
  }, []);
  return <span className={className}>{now}</span>;
}

/** Global keys, desktop convention. Pages opt in with data-hotkey="new|search|cancel" on the relevant element. */
function Hotkeys() {
  const router = useRouter();
  useEffect(() => {
    const click = (sel: string) => { const el = document.querySelector<HTMLElement>(`[data-hotkey="${sel}"]`); if (el) { el.click(); return true; } return false; };
    const onKey = (e: KeyboardEvent) => {
      const inField = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName);
      if (e.key === "F2") { if (click("new")) e.preventDefault(); }
      else if (e.key === "F3" || (e.key === "/" && !inField)) { const s = document.querySelector<HTMLInputElement>('[data-hotkey="search"]'); if (s) { e.preventDefault(); s.focus(); s.select(); } }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { const f = (e.target as HTMLElement).closest("form") ?? document.querySelector("form[data-hotkey-form]"); if (f) { e.preventDefault(); (f as HTMLFormElement).requestSubmit(); } }
      else if (e.key === "Escape") { if (inField && (e.target as HTMLElement).closest("form")) (e.target as HTMLElement).blur(); else if (!click("cancel")) router.back(); }
    };
    window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey);
  }, [router]);
  return null;
}
