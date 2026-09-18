"use client";
import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { NavGroup, QUICK_NEW } from "./nav";
import { Icon } from "./icons";
import { ToastHost } from "@/components/ui/toast";
import { NavigationProgress } from "./NavigationProgress";
import { fmtDateTime } from "@/lib/format";

type Quick = (typeof QUICK_NEW)[number];
type Props = { nav: NavGroup[]; quickNew: Quick[]; business: string; location: string; user: string; roles: string; signOut: () => Promise<void>; children: React.ReactNode };

/** Native-app frame: title bar → menu bar → [sidebar | work area] → status bar. */
export function AppShell({ nav, quickNew, business, location, user, roles, signOut, children }: Props) {
  const path = usePathname();
  // null = automatic: open on desktop (lg+), closed on tablets/phones; the ☰ button sets it explicitly.
  const [sidebar, setSidebar] = useState<boolean | null>(null);
  const toggleSidebar = () => setSidebar((s) => !(s ?? window.matchMedia("(min-width: 1024px)").matches));
  // On small screens the sidebar is an overlay: close it after picking a page.
  const closeIfOverlay = () => { if (!window.matchMedia("(min-width: 1024px)").matches) setSidebar(null); };
  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <div className="flex h-9 shrink-0 items-center gap-3 bg-title px-3 text-[12.5px] text-white">
        <span className="flex items-center gap-2 font-semibold tracking-tight"><span className="flex h-5 w-5 items-center justify-center rounded bg-brand text-[11px] font-bold">B</span>Billing &amp; Order</span>
        <span className="h-4 w-px bg-white/20" />
        <span className="hidden truncate text-white/85 sm:inline">{business}</span>
        <span className="hidden text-white/35 sm:inline">/</span>
        <span className="flex items-center gap-1 truncate text-white/85"><Icon name="pin" className="h-3.5 w-3.5 text-white/60" />{location}</span>
        <Clock className="ml-auto hidden text-white/60 tabular-nums sm:inline" />
        <UserMenu user={user} roles={roles} signOut={signOut} />
      </div>
      <MenuBar nav={nav} quickNew={quickNew} onToggleSidebar={toggleSidebar} />
      <div className="relative flex min-h-0 flex-1">
        {sidebar !== false && (
          <div className={`${sidebar === null ? "hidden lg:flex" : "flex"} max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:z-40 max-lg:shadow-xl`} onClick={(e) => { if ((e.target as HTMLElement).closest("a")) closeIfOverlay(); }}>
            <Sidebar nav={nav} path={path} />
          </div>
        )}
        {sidebar && <button aria-label="Close menu" className="absolute inset-0 z-30 bg-black/20 lg:hidden" onClick={() => setSidebar(null)} />}
        <main className="min-w-0 flex-1 overflow-auto p-2 sm:p-4">{children}</main>
      </div>
      <div className="flex h-6 shrink-0 items-center gap-4 border-t border-line bg-white px-3 text-[11.5px] text-ink-soft">
        <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-accent" /><b className="font-semibold text-ink">{user}</b> · {roles}</span>
        <span>{location}</span>
        <span className="ml-auto hidden gap-3 md:flex"><Hint k="F2">New</Hint><Hint k="F3">Search</Hint><Hint k="Ctrl+S">Save</Hint><Hint k="Esc">Cancel</Hint></span>
      </div>
      <Hotkeys />
      <ToastHost />
      <Suspense fallback={null}><NavigationProgress /></Suspense>
    </div>
  );
}

function Hint({ k, children }: { k: string; children: React.ReactNode }) { return <span><span className="kbd">{k}</span> {children}</span>; }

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
      <button onClick={() => setOpen((o) => !o)} className="flex h-7 items-center gap-1.5 rounded-md px-1.5 hover:bg-white/10" title={user}>
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-brand text-[10px] font-bold text-white">{initials}</span>
        <span className="text-white/50">▾</span>
      </button>
      {/* Closing on click must skip the form: unmounting it here clears the button's form owner before the
          browser submits, so the sign-out action never runs. The redirect to /login unmounts the shell anyway. */}
      {open && (
        <div className="menu menu-right !min-w-52 text-ink" onClick={(e) => { if (!(e.target as HTMLElement).closest("form")) setOpen(false); }}>
          <div className="px-2.5 py-1.5"><div className="font-semibold">{user}</div><div className="text-[11.5px] text-ink-soft">{roles}</div></div>
          <hr className="my-1 border-line-soft" />
          <form action={signOut}><button className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-brand-soft hover:text-brand-2"><Icon name="back" />Sign out</button></form>
        </div>
      )}
    </div>
  );
}

function MenuBar({ nav, quickNew, onToggleSidebar }: { nav: NavGroup[]; quickNew: Quick[]; onToggleSidebar: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const ref = useDismiss(() => setOpen(null));
  return (
    <div ref={ref} className="flex h-8 shrink-0 items-stretch border-b border-line bg-white px-1 select-none">
      <button onClick={onToggleSidebar} title="Toggle sidebar" className="my-1 rounded px-2 text-ink-soft hover:bg-sel hover:text-ink">☰</button>
      {nav.map((g) => {
        // A group with a single (built) item needs no dropdown — the title links straight to it.
        const only = g.items.length === 1 && !g.items[0]?.soon ? g.items[0] : undefined;
        return (
        // Phones: the same links live in the ☰ sidebar (dropdowns can't scroll sideways).
        only ? (
          <Link key={g.title} href={only.href} onClick={() => setOpen(null)} onMouseEnter={() => open && setOpen(null)}
            className="my-1 hidden items-center rounded px-2.5 text-[12.5px] font-medium text-ink hover:bg-zebra md:flex">{g.title}</Link>
        ) : (
        <div key={g.title} className="relative hidden md:flex">
          <button onClick={() => setOpen(open === g.title ? null : g.title)} onMouseEnter={() => open && setOpen(g.title)}
            className={`my-1 rounded px-2.5 text-[12.5px] font-medium ${open === g.title ? "bg-brand-soft text-brand-2" : "text-ink hover:bg-zebra"}`}>{g.title}</button>
          {open === g.title && (
            <div className="menu" onClick={() => setOpen(null)}>
              {g.items.map((i) => i.soon
                ? <span key={i.href}><span className="flex items-center gap-2"><Icon name={i.icon} className="h-3.5 w-3.5" />{i.label}</span><em className="not-italic text-[10px]">soon</em></span>
                : <Link key={i.href} href={i.href}><span className="flex items-center gap-2"><Icon name={i.icon} className="h-3.5 w-3.5 text-ink-soft" />{i.label}</span>{i.hotkey && <span className="kbd">{i.hotkey}</span>}</Link>)}
            </div>
          )}
        </div>
        )
        );
      })}
      {quickNew.length > 0 && (
        <div className="relative ml-auto flex">
          <button onClick={() => setOpen(open === "__new" ? null : "__new")} className={`my-1 flex items-center gap-1 rounded-md px-2.5 text-[12.5px] font-semibold ${open === "__new" ? "bg-brand-2 text-white" : "bg-brand text-white hover:bg-brand-2"}`}>
            <Icon name="plus" className="h-3.5 w-3.5" />New<span className="ml-0.5 opacity-70">▾</span>
          </button>
          {open === "__new" && (
            <div className="menu menu-right !min-w-64" onClick={() => setOpen(null)}>
              {quickNew.map((q) => q.soon
                ? <span key={q.href} className="!py-2"><span className="flex items-center gap-2.5"><Icon name={q.icon} />{q.label}</span><em className="not-italic text-[10px]">soon</em></span>
                : <Link key={q.href} href={q.href} className="!justify-start !py-2"><span className="flex h-7 w-7 items-center justify-center rounded-md bg-brand-soft text-brand-2"><Icon name={q.icon} /></span><span><span className="block font-medium">{q.label}</span>{q.desc && <span className="block text-[11px] text-ink-soft">{q.desc}</span>}</span></Link>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Sidebar({ nav, path }: { nav: NavGroup[]; path: string }) {
  // Lazy init from localStorage after mount to avoid hydration mismatch (server renders all groups open).
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    let saved: Record<string, boolean> = {};
    try { saved = JSON.parse(localStorage.getItem("nav.collapsed") ?? "{}"); } catch { /* ignore */ }
    const t = setTimeout(() => { setCollapsed(saved); setHydrated(true); }, 0);
    return () => clearTimeout(t);
  }, []);
  const toggle = (t: string) => setCollapsed((c) => { const n = { ...c, [t]: !c[t] }; try { localStorage.setItem("nav.collapsed", JSON.stringify(n)); } catch { /* ignore */ } return n; });
  return (
    <aside className="w-[210px] shrink-0 overflow-auto border-r border-line bg-white py-2 text-[12.5px]">
      {nav.map((g) => {
        const hasActive = g.items.some((i) => path === i.href || (i.href !== "/settings" && path.startsWith(i.href + "/")));
        const open = !hydrated || !collapsed[g.title] || hasActive;
        return (
          <div key={g.title} className="mb-1 px-2">
            <button onClick={() => toggle(g.title)} className="flex w-full items-center gap-1 rounded px-2 pt-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft hover:text-ink">
              <span className={`inline-block text-[9px] transition-transform ${open ? "rotate-90" : ""}`}>▶</span>{g.title}
            </button>
            {open && g.items.map((i) => {
              const active = path === i.href || (i.href !== "/settings" && path.startsWith(i.href + "/"));
              return i.soon
                ? <div key={i.href} className="flex items-center gap-2 rounded-md px-2 py-[5px] text-[#a1a7b0]" title="Coming soon"><Icon name={i.icon} className="h-4 w-4" />{i.label}</div>
                : <Link key={i.href} href={i.href} className={`flex items-center gap-2 rounded-md px-2 py-[5px] ${active ? "bg-brand-soft font-semibold text-brand-2" : "text-ink hover:bg-zebra"}`}><Icon name={i.icon} className={`h-4 w-4 ${active ? "text-brand" : "text-ink-soft"}`} />{i.label}</Link>;
            })}
          </div>
        );
      })}
    </aside>
  );
}

function Clock({ className }: { className?: string }) {
  const [now, setNow] = useState<string>("");
  useEffect(() => {
    const tick = () => setNow(fmtDateTime(new Date()));
    tick(); const t = setInterval(tick, 15000); return () => clearInterval(t);
  }, []);
  return <span className={className}>{now}</span>;
}

/** Global keys. Pages opt in with data-hotkey="new|search|cancel"; tables with data-href rows become clickable. */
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
      else if (e.key === "Escape") { if (inField && (e.target as HTMLElement).closest("form")) (e.target as HTMLElement).blur(); else if (!click("cancel") && !window.location.pathname.startsWith("/pos")) router.back(); } // the POS owns Esc (clear cart / close sheet): leaving would lose the cart
    };
    const onRow = (e: MouseEvent) => {
      const t = e.target as HTMLElement; if (t.closest("a,button,input,select,label,dialog")) return;
      const tr = t.closest<HTMLElement>("tr[data-href]"); if (tr?.dataset.href) router.push(tr.dataset.href);
    };
    window.addEventListener("keydown", onKey); document.addEventListener("click", onRow);
    return () => { window.removeEventListener("keydown", onKey); document.removeEventListener("click", onRow); };
  }, [router]);
  return null;
}
