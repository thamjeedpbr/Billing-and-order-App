"use client";
import { Suspense, useEffect, useEffectEvent, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { NavGroup, QUICK_NEW } from "./nav";
import { Icon } from "./icons";
import { ToastHost } from "@/components/ui/toast";
import { NavigationProgress } from "./NavigationProgress";
import { NewPanel } from "./NewPanel";
import { fmtDateTime } from "@/lib/format";

type Quick = (typeof QUICK_NEW)[number];
type Props = { nav: NavGroup[]; quickNew: Quick[]; business: string; location: string; user: string; roles: string; signOut: () => Promise<void>; children: React.ReactNode;
  /** plan standing (docs/19 §6): trial ending, past due, read-only */
  notice?: { tone: "info" | "warn" | "error"; text: string } | null };

const isActive = (path: string, href: string) => path === href || (href !== "/settings" && path.startsWith(href + "/"));
const isDesktop = () => window.matchMedia("(min-width: 1024px)").matches;

/** Native-app frame: header (brand · menus · New · user) → [sidebar | work area] → status bar. */
export function AppShell({ nav, quickNew, business, location, user, roles, signOut, children, notice }: Props) {
  const path = usePathname();
  // Hidden by default; on desktop the ☰ choice is remembered (per browser). On tablets/phones it is an overlay.
  const [sidebar, setSidebar] = useState(false);
  useEffect(() => {
    let saved = false;
    try { saved = localStorage.getItem("nav.sidebar") === "1"; } catch { /* ignore */ }
    const t = setTimeout(() => { if (saved && isDesktop()) setSidebar(true); }, 0);
    return () => clearTimeout(t);
  }, []);
  // Focus the menu search only when the user opens the sidebar (not when it is restored open on page load).
  const [focusSearch, setFocusSearch] = useState(false);
  const toggleSidebar = () => {
    const next = !sidebar;
    setSidebar(next); setFocusSearch(next);
    if (isDesktop()) try { localStorage.setItem("nav.sidebar", next ? "1" : "0"); } catch { /* ignore */ }
  };
  // Ctrl/⌘+B toggles the sidebar, like most desktop apps.
  const onToggleKey = useEffectEvent(toggleSidebar);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") { e.preventDefault(); onToggleKey(); } };
    window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey);
  }, []);
  // On small screens the sidebar is an overlay: close it after picking a page.
  const closeIfOverlay = () => { if (!isDesktop()) setSidebar(false); };
  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <Header nav={nav} quickNew={quickNew} path={path} business={business} location={location} user={user} roles={roles} signOut={signOut}
        sidebarOpen={sidebar} onToggleSidebar={toggleSidebar} />
      <div className="relative flex min-h-0 flex-1">
        {sidebar && (
          <div className="flex max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:z-40 max-lg:shadow-xl" onClick={(e) => { if ((e.target as HTMLElement).closest("a")) closeIfOverlay(); }}>
            <Sidebar nav={nav} path={path} autoFocus={focusSearch} onNavigate={closeIfOverlay} />
          </div>
        )}
        {sidebar && <button aria-label="Close menu" className="absolute inset-0 z-30 bg-black/20 lg:hidden" onClick={() => setSidebar(false)} />}
        <main className="min-w-0 flex-1 overflow-auto p-2 sm:p-4">
          {notice && (
            <Link href="/settings/subscription" className={`mb-2 block rounded-md border px-3 py-1.5 text-[12.5px] font-medium ${notice.tone === "error" ? "border-red-200 bg-red-50 text-red-800" : notice.tone === "warn" ? "border-amber-200 bg-amber-50 text-amber-900" : "border-blue-200 bg-blue-50 text-blue-900"}`}>{notice.text} →</Link>
          )}
          {children}
        </main>
      </div>
      <div className="flex h-6 shrink-0 items-center gap-4 border-t border-line bg-white px-3 text-[11.5px] text-ink-soft">
        <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-accent" /><b className="font-semibold text-ink">{user}</b> · {roles}</span>
        <span>{location}</span>
        <Clock className="hidden tabular-nums sm:inline" />
        <span className="ml-auto hidden gap-3 md:flex"><Hint k="Ctrl+B">Menu</Hint><Hint k="F2">New</Hint><Hint k="F3">Search</Hint><Hint k="Ctrl+S">Save</Hint><Hint k="Esc">Cancel</Hint></span>
      </div>
      <Hotkeys />
      <ToastHost />
      <Suspense fallback={null}><NavigationProgress /></Suspense>
    </div>
  );
}

function Hint({ k, children }: { k: string; children: React.ReactNode }) { return <span><span className="kbd">{k}</span> {children}</span>; }

/** Close an open dropdown on outside click or Esc. Esc stops there so the global "Esc = back" hotkey doesn't also fire. */
function useDismiss(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const click = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    document.addEventListener("mousedown", click); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", click); document.removeEventListener("keydown", key); };
  }, [open, onClose]);
  return ref;
}

function UserMenu({ user, roles, location, signOut }: { user: string; roles: string; location: string; signOut: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const initials = user.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  return (
    <div ref={ref} className="relative flex">
      <button onClick={() => setOpen((o) => !o)} title={user} aria-expanded={open}
        className={`my-1.5 flex items-center gap-2 rounded-full py-0.5 pr-2 pl-0.5 transition-colors ${open ? "bg-sel" : "hover:bg-zebra"}`}>
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br from-brand to-brand-2 text-[11px] font-bold text-white">{initials}</span>
        <span className="hidden max-w-32 truncate text-[12.5px] font-medium text-ink xl:block">{user}</span>
        <Icon name="chevron" className={`h-3 w-3 text-ink-soft transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {/* Closing on click must skip the form: unmounting it here clears the button's form owner before the
          browser submits, so the sign-out action never runs. The redirect to /login unmounts the shell anyway. */}
      {open && (
        <div className="menu menu-right !min-w-60 text-ink" onClick={(e) => { if (!(e.target as HTMLElement).closest("form")) setOpen(false); }}>
          <div className="flex items-center gap-2.5 px-2.5 py-2">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-brand to-brand-2 text-[12px] font-bold text-white">{initials}</span>
            <div className="min-w-0"><div className="truncate font-semibold">{user}</div><div className="truncate text-[11.5px] text-ink-soft">{roles}</div></div>
          </div>
          <div className="!flex !justify-start !gap-2 px-2.5 pb-2 text-[11.5px] text-ink-soft"><Icon name="pin" className="h-3.5 w-3.5" />{location}</div>
          <hr className="my-1 border-line-soft" />
          <form action={signOut}><button className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-red-600 hover:bg-red-50"><Icon name="logout" />Sign out</button></form>
        </div>
      )}
    </div>
  );
}

type HeaderProps = { nav: NavGroup[]; quickNew: Quick[]; path: string; business: string; location: string; user: string; roles: string; signOut: () => Promise<void>; sidebarOpen: boolean; onToggleSidebar: () => void };

function Header({ nav, quickNew, path, business, location, user, roles, signOut, sidebarOpen, onToggleSidebar }: HeaderProps) {
  const [open, setOpen] = useState<string | null>(null);
  const ref = useDismiss(open !== null, () => setOpen(null));
  const [newOpen, setNewOpen] = useState(false);
  // Alt+N opens the New panel from anywhere (Option+N on a Mac types "˜", so match the physical key).
  useEffect(() => {
    if (!quickNew.length) return;
    const onKey = (e: KeyboardEvent) => { if (e.altKey && e.code === "KeyN" && !e.ctrlKey && !e.metaKey) { e.preventDefault(); setOpen(null); setNewOpen(true); } };
    window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey);
  }, [quickNew.length]);
  const tab = (active: boolean, isOpen = false) =>
    `relative my-2 flex items-center gap-1 rounded-md px-2 text-[13px] xl:px-2.5 font-medium transition-colors ${isOpen ? "bg-sel text-brand-2" : active ? "text-brand-2" : "text-ink/80 hover:bg-zebra hover:text-ink"}`;
  const underline = <span className="absolute inset-x-2 -bottom-2 h-0.5 rounded-full bg-brand" />;
  return (
    <header ref={ref} className="relative z-50 flex h-12 shrink-0 items-stretch gap-1 border-b border-line bg-white px-2 shadow-[0_1px_2px_rgba(16,24,40,.04)] select-none">
      <button onClick={onToggleSidebar} title="Toggle menu (Ctrl+B)" aria-label="Toggle menu" aria-pressed={sidebarOpen}
        className={`my-2 flex w-9 items-center justify-center rounded-md transition-colors ${sidebarOpen ? "bg-sel text-brand-2" : "text-ink-soft hover:bg-zebra hover:text-ink"}`}>
        <Icon name="menu" className="h-5 w-5" />
      </button>
      <Link href="/dashboard" title={`${business} · ${location}`} className="mr-2 flex min-w-0 items-center gap-2 pl-1">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-brand to-brand-2 text-[13px] font-bold text-white shadow-sm">B</span>
        <span className="min-w-0 leading-tight lg:hidden xl:block">
          <span className="block max-w-40 truncate text-[13px] font-semibold text-ink">{business}</span>
          <span className="flex max-w-40 items-center gap-0.5 truncate text-[11px] text-ink-soft"><Icon name="pin" className="h-3 w-3 shrink-0" />{location}</span>
        </span>
      </Link>
      <span className="my-3 hidden w-px bg-line lg:block" />
      {/* Below lg the same links live in the ☰ sidebar. */}
      <nav className="hidden min-w-0 items-stretch gap-0.5 lg:flex">
        {nav.map((g) => {
          const active = g.items.some((i) => isActive(path, i.href));
          // A group with a single (built) item needs no dropdown — the title links straight to it.
          const only = g.items.length === 1 && !g.items[0]?.soon ? g.items[0] : undefined;
          if (only) return (
            <Link key={g.title} href={only.href} onClick={() => setOpen(null)} onMouseEnter={() => open && setOpen(null)} className={tab(active)}>
              {g.title}{active && underline}
            </Link>
          );
          const isOpen = open === g.title;
          return (
            <div key={g.title} className="relative flex">
              <button onClick={() => setOpen(isOpen ? null : g.title)} onMouseEnter={() => open && setOpen(g.title)} aria-expanded={isOpen} className={tab(active, isOpen)}>
                {g.title}<Icon name="chevron" className={`h-3 w-3 opacity-60 transition-transform ${isOpen ? "rotate-180" : ""}`} />{active && !isOpen && underline}
              </button>
              {isOpen && (
                <div className="menu !top-[calc(100%-4px)]" onClick={() => setOpen(null)}>
                  <div className="px-2.5 pt-1 pb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft">{g.title}</div>
                  {g.items.map((i) => i.soon
                    ? <span key={i.href}><span className="flex items-center gap-2"><Icon name={i.icon} className="h-4 w-4" />{i.label}</span><em className="not-italic text-[10px]">soon</em></span>
                    : <Link key={i.href} href={i.href} className={isActive(path, i.href) ? "!bg-brand-soft font-semibold !text-brand-2" : ""}>
                        <span className="flex items-center gap-2"><Icon name={i.icon} className={`h-4 w-4 ${isActive(path, i.href) ? "text-brand" : "text-ink-soft"}`} />{i.label}</span>{i.hotkey && <span className="kbd">{i.hotkey}</span>}
                      </Link>)}
                </div>
              )}
            </div>
          );
        })}
      </nav>
      <div className="ml-auto flex items-stretch gap-2">
        {quickNew.length > 0 && (
          <button onClick={() => { setOpen(null); setNewOpen(true); }} aria-haspopup="dialog" aria-expanded={newOpen} title="Create new (Alt+N)"
            className={`my-2 flex items-center gap-1.5 rounded-md px-3 text-[13px] font-semibold text-white shadow-sm transition-colors ${newOpen ? "bg-brand-2" : "bg-brand hover:bg-brand-2"}`}>
            <Icon name="plus" className="h-4 w-4" /><span className="hidden sm:inline">New</span>
          </button>
        )}
        {newOpen && <NewPanel items={quickNew} onClose={() => setNewOpen(false)} />}
        <span className="my-3 w-px bg-line" />
        <UserMenu user={user} roles={roles} location={location} signOut={signOut} />
      </div>
    </header>
  );
}

function Sidebar({ nav, path, autoFocus, onNavigate }: { nav: NavGroup[]; path: string; autoFocus: boolean; onNavigate: () => void }) {
  const router = useRouter();
  // Lazy init from localStorage after mount to avoid hydration mismatch (server renders all groups open).
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [hydrated, setHydrated] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let saved: Record<string, boolean> = {};
    try { saved = JSON.parse(localStorage.getItem("nav.collapsed") ?? "{}"); } catch { /* ignore */ }
    const t = setTimeout(() => { setCollapsed(saved); setHydrated(true); }, 0);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => { if (autoFocus) input.current?.focus(); }, [autoFocus]);
  const toggle = (t: string) => setCollapsed((c) => { const n = { ...c, [t]: !c[t] }; try { localStorage.setItem("nav.collapsed", JSON.stringify(n)); } catch { /* ignore */ } return n; });

  // Search: match the item or its group ("inventory" lists every inventory page); groups ignore their collapsed state.
  const term = q.trim().toLowerCase();
  const shown = term
    ? nav.map((g) => ({ ...g, items: g.items.filter((i) => !i.soon && (i.label.toLowerCase().includes(term) || g.title.toLowerCase().includes(term))) })).filter((g) => g.items.length)
    : nav;
  const hits = term ? shown.flatMap((g) => g.items) : [];
  const go = (href: string) => { setQ(""); onNavigate(); router.push(href); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter") { const h = hits[active]; if (h) { e.preventDefault(); go(h.href); } }
    else if (e.key === "Escape") { e.stopPropagation(); if (q) setQ(""); else input.current?.blur(); } // never the page's Esc = back
  };

  let n = -1;
  return (
    <aside className="flex w-[220px] shrink-0 flex-col border-r border-line bg-white text-[12.5px]">
      <div className="border-b border-line-soft p-2">
        <label className="flex h-8 items-center gap-1.5 rounded-md border border-line bg-zebra px-2 focus-within:border-brand focus-within:bg-white focus-within:ring-2 focus-within:ring-brand/15">
          <Icon name="search" className="h-3.5 w-3.5 shrink-0 text-ink-soft" />
          <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setActive(0); }} onKeyDown={onKey}
            placeholder="Search menu…" aria-label="Search menu" className="h-full min-w-0 flex-1 bg-transparent !outline-none placeholder:text-ink-soft/70" />
          {q && <button onClick={() => { setQ(""); input.current?.focus(); }} aria-label="Clear search" className="rounded p-0.5 text-ink-soft hover:bg-line-soft hover:text-ink"><Icon name="x" className="h-3.5 w-3.5" /></button>}
        </label>
      </div>
      <nav className="min-h-0 flex-1 overflow-auto py-2">
        {term && hits.length === 0 && <p className="px-4 py-6 text-center text-ink-soft">No menu item matches &ldquo;{q}&rdquo;</p>}
        {shown.map((g) => {
          const hasActive = g.items.some((i) => isActive(path, i.href));
          const open = !!term || !hydrated || !collapsed[g.title] || hasActive;
          return (
            <div key={g.title} className="mb-1 px-2">
              <button onClick={() => toggle(g.title)} disabled={!!term} className="flex w-full items-center gap-1 rounded px-2 pt-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft hover:text-ink disabled:hover:text-ink-soft">
                {!term && <span className={`inline-block text-[9px] transition-transform ${open ? "rotate-90" : ""}`}>▶</span>}{g.title}
              </button>
              {open && g.items.map((i) => {
                const current = isActive(path, i.href);
                const hit = term ? ++n === active : false;
                return i.soon
                  ? <div key={i.href} className="flex items-center gap-2 rounded-md px-2 py-[5px] text-[#a1a7b0]" title="Coming soon"><Icon name={i.icon} className="h-4 w-4" />{i.label}</div>
                  : <Link key={i.href} href={i.href} onClick={() => setQ("")}
                      className={`flex items-center gap-2 rounded-md px-2 py-[5px] ${current ? "bg-brand-soft font-semibold text-brand-2" : hit ? "bg-sel text-brand-2 ring-1 ring-brand/30" : "text-ink hover:bg-zebra"}`}>
                      <Icon name={i.icon} className={`h-4 w-4 ${current || hit ? "text-brand" : "text-ink-soft"}`} /><Highlight text={i.label} term={term} />
                    </Link>;
              })}
            </div>
          );
        })}
      </nav>
      {term && hits.length > 0 && <div className="border-t border-line-soft px-3 py-1.5 text-[11px] text-ink-soft"><span className="kbd">↑</span><span className="kbd">↓</span> move · <span className="kbd">Enter</span> open</div>}
    </aside>
  );
}

/** Bold the matched part of a menu label. */
function Highlight({ text, term }: { text: string; term: string }) {
  const at = term ? text.toLowerCase().indexOf(term) : -1;
  if (at < 0) return <>{text}</>;
  return <>{text.slice(0, at)}<mark className="rounded-sm bg-amber-100 text-inherit">{text.slice(at, at + term.length)}</mark>{text.slice(at + term.length)}</>;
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
