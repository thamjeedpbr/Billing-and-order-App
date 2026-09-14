"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { NavGroup, QUICK_NEW } from "./nav";
import { Icon } from "./icons";
import { ToastHost } from "@/components/ui/toast";

type Quick = (typeof QUICK_NEW)[number];
type Props = { nav: NavGroup[]; quickNew: Quick[]; business: string; location: string; user: string; roles: string; signOut: () => Promise<void>; children: React.ReactNode };

/** Desktop-style window: title bar → menu bar → [sidebar | work area] → status bar. */
export function AppShell({ nav, quickNew, business, location, user, roles, signOut, children }: Props) {
  const path = usePathname();
  const [sidebar, setSidebar] = useState(true);
  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <div className="flex h-8 shrink-0 items-center gap-3 bg-brand px-3 text-white">
        <span className="font-bold tracking-wide">Billing &amp; Order</span>
        <span className="text-white/50">|</span>
        <span className="truncate">{business}</span>
        <span className="text-white/50">▸</span>
        <span className="flex items-center gap-1 truncate text-white/90"><Icon name="pin" className="h-3.5 w-3.5" />{location}</span>
        <Clock className="ml-auto text-white/80 tabular-nums" />
        <UserMenu user={user} roles={roles} signOut={signOut} />
      </div>
      <MenuBar nav={nav} quickNew={quickNew} onToggleSidebar={() => setSidebar((s) => !s)} />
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
      <ToastHost />
    </div>
  );
}

function Hint({ k, children }: { k: string; children: React.ReactNode }) { return <span><span className="kbd">{k}</span> {children}</span>; }

/** Click-outside + Esc closer for dropdowns. */
function useDismiss(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const click = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("mousedown", click); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", click); document.removeEventListener("keydown", key); };
  }, [onClose]);
  return ref;
}

function UserMenu({ user, roles, signOut }: { user: string; roles: string; signOut: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(() => setOpen(false));
  const initials = user.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen((o) => !o)} className="flex h-6 items-center gap-1.5 rounded-[3px] px-1.5 hover:bg-white/15" title={user}>
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/90 text-[10px] font-bold text-brand">{initials}</span>
        <span className="text-white/70">▾</span>
      </button>
      {open && (
        <div className="menu menu-right mt-1 !min-w-52 text-ink" onClick={() => setOpen(false)}>
          <div className="px-3 py-1.5"><div className="font-semibold">{user}</div><div className="text-[11.5px] text-ink-soft">{roles}</div></div>
          <hr className="my-1 border-line-soft" />
          <form action={signOut}><button className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sel"><Icon name="back" />Sign out</button></form>
        </div>
      )}
    </div>
  );
}

function MenuBar({ nav, quickNew, onToggleSidebar }: { nav: NavGroup[]; quickNew: Quick[]; onToggleSidebar: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const ref = useDismiss(() => setOpen(null));
  const item = (label: string, key: string) => (
    <button key={key} onClick={() => setOpen(open === key ? null : key)} onMouseEnter={() => open && setOpen(key)}
      className={`flex h-full items-center gap-1 px-3 ${open === key ? "bg-brand text-white" : "hover:bg-sel"}`}>{label}</button>
  );
  return (
    <div ref={ref} className="flex h-7 shrink-0 items-stretch border-b border-line bg-[#f7f9fb] px-1 select-none">
      <button onClick={onToggleSidebar} title="Toggle sidebar" className="px-2 text-ink-soft hover:bg-sel">☰</button>
      {nav.map((g) => (
        <div key={g.title} className="relative">
          {item(g.title, g.title)}
          {open === g.title && (
            <div className="menu" onClick={() => setOpen(null)}>
              {g.items.map((i) => i.soon
                ? <span key={i.href}><span className="flex items-center gap-2"><Icon name={i.icon} className="h-3.5 w-3.5" />{i.label}</span><em className="not-italic text-[10px]">soon</em></span>
                : <Link key={i.href} href={i.href}><span className="flex items-center gap-2"><Icon name={i.icon} className="h-3.5 w-3.5 text-ink-soft" />{i.label}</span>{i.hotkey && <span className="kbd">{i.hotkey}</span>}</Link>)}
            </div>
          )}
        </div>
      ))}
      {quickNew.length > 0 && (
        <div className="relative ml-auto">
          <button onClick={() => setOpen(open === "__new" ? null : "__new")} className={`flex h-full items-center gap-1 px-3 font-semibold ${open === "__new" ? "bg-accent text-white" : "text-accent hover:bg-green-50"}`}>
            <Icon name="plus" className="h-3.5 w-3.5" />New ▾
          </button>
          {open === "__new" && (
            <div className="menu menu-right !min-w-60" onClick={() => setOpen(null)}>
              {quickNew.map((q) => q.soon
                ? <span key={q.href} className="!py-2"><span className="flex items-center gap-2.5"><Icon name={q.icon} />{q.label}</span><em className="not-italic text-[10px]">soon</em></span>
                : <Link key={q.href} href={q.href} className="!py-2"><span className="flex items-center gap-2.5"><Icon name={q.icon} className="h-4 w-4 text-brand-2" /><span><span className="block font-medium">{q.label}</span>{q.desc && <span className="block text-[11px] text-ink-soft">{q.desc}</span>}</span></span></Link>)}
            </div>
          )}
        </div>
      )}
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
              ? <div key={i.href} className="flex items-center gap-2 px-4 py-1 text-[#9aa5b1]" title="Coming soon"><Icon name={i.icon} className="h-3.5 w-3.5" />{i.label}</div>
              : <Link key={i.href} href={i.href} className={`flex items-center gap-2 border-l-2 px-4 py-1 ${active ? "border-brand-2 bg-sel font-semibold text-brand" : "border-transparent hover:bg-[#e9eef4]"}`}><Icon name={i.icon} className={`h-3.5 w-3.5 ${active ? "text-brand-2" : "text-ink-soft"}`} />{i.label}</Link>;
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
      if (document.querySelector("dialog[open]")) return;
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
