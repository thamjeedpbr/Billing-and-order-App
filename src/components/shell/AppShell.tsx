"use client";
import { ClockButton } from "@/components/hrm/ClockButton";
import { openQuickHref } from "@/lib/quick-windows";
import { Suspense, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { NavGroup, QUICK_NEW } from "./nav";
import { onPhone, phoneSaleHref } from "@/lib/phone-sale";
import { Icon } from "./icons";
import { ConnectionSwitch } from "./ConnectionSwitch";
import { VideoDock } from "@/components/video/VideoDock";
import { ToastHost } from "@/components/ui/toast";
import { NavigationProgress } from "./NavigationProgress";
import { NewPanel } from "./NewPanel";
import { PhoneTables } from "@/components/ui/PhoneTables";
import { PhoneBar } from "@/components/ui/PhoneBar";
import { Dock } from "./Dock";
import { QuickWindows } from "./QuickWindows";
import { KeySheet } from "./KeySheet";
import { BluetoothPrinting } from "@/components/print/BluetoothPrinting";
import { AiButton } from "./AiAssistant";
import { UnreadBadge } from "@/components/whatsapp/UnreadBadge";
import { NewOrdersBadge, OrderAlert, type AlertConfig } from "@/components/orders/OrderAlerts";

type Quick = (typeof QUICK_NEW)[number];
type Props = { /** the new-order alert, for those who can get one */ orderAlert?: AlertConfig | null; /** phones sell on New bill, never on the POS (lib/phone-sale.ts) */ phoneBill?: boolean; nav: NavGroup[]; quickNew: Quick[]; business: string; location: string; user: string; roles: string; signOut: () => Promise<void>; children: React.ReactNode; /** business:user when this user may record videos (docs/30 §4) */ video?: string | null;
  /** plan standing (docs/19 §6): trial ending, past due, read-only */
  notice?: { tone: "info" | "warn" | "error"; text: string } | null;
  /** The logo's link, and the user's own full-screen place (POS / kitchen) to go back to — Settings › Users › Start screen. */
  home?: { href: string; back: { href: string; label: string } | null };
  /** The AI button (docs/26 › AI button): this user may connect AI apps (ai.connect) and the module is on. */
  ai?: boolean;
  /** docs/32 H3: the Clock in / out button (hrm.attendance.clock, module on) */
  clock?: boolean;
  /** docs/32 H4: My HR in the avatar menu (hrm.self, module on) */
  myHr?: boolean };

const hrefPath = (href: string) => href.split("?")[0]!;
const isActive = (path: string, href: string) => { const h = hrefPath(href); return path === h || path.startsWith(h + "/"); };
/**
 * The one menu link for this page: the longest matching path wins, so /sales/orders/5 marks "Sales orders", not
 * "Sales bills" too, and /staff/payroll marks Payroll, not Staff. A plain link beats one with a ?query on the same path.
 */
function currentHref(nav: NavGroup[], path: string): string | null {
  let best: string | null = null;
  for (const g of nav) for (const i of g.items) {
    if (i.soon || !isActive(path, i.href)) continue;
    const len = hrefPath(i.href).length, bestLen = best ? hrefPath(best).length : -1;
    if (len > bestLen || (len === bestLen && best!.includes("?") && !i.href.includes("?"))) best = i.href;
  }
  return best;
}
/** The page's name for the phone bar: its menu label ("Home" for the dashboard). */
function pageName(nav: NavGroup[], current: string | null, path: string): string {
  if (path === "/dashboard") return "Home";
  const item = nav.flatMap((g) => g.items).find((i) => i.href === current && !i.soon);
  if (item) return item.label;
  const word = path.split("/").filter((p) => p && !/^\d+$/.test(p)).at(-1) ?? "Home";
  return (word.charAt(0).toUpperCase() + word.slice(1)).replace(/-/g, " ");
}
const isDesktop = () => window.matchMedia("(min-width: 1024px)").matches;

/** sessionStorage flag: this tab left the POS for another screen (set by the POS's More › Other screens). */
export const POS_RETURN = "pos_return";

/** App frame: blue top band (☰ · business · menus · Actions · user) → [sidebar | work area] → dock of minimised screens. */
export function AppShell({ orderAlert, phoneBill = false, nav, quickNew, business, location, user, roles, signOut, children, notice, home, ai, clock, myHr, video }: Props) {
  // what the Alt+R / Alt+P / Alt+X / F4 keys may open for this user (the Actions list is already filtered by permission)
  const quickHrefs = quickNew.map((q) => q.href);
  const path = usePathname();
  const current = currentHref(nav, path);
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
    // not on phones: focusing the search would pop the keyboard up over the menu
    setSidebar(next); setFocusSearch(next && window.matchMedia("(min-width: 640px)").matches);
    if (isDesktop()) try { localStorage.setItem("nav.sidebar", next ? "1" : "0"); } catch { /* ignore */ }
  };
  // Ctrl/⌘+B toggles the sidebar, like most desktop apps.
  const onToggleKey = useEffectEvent(toggleSidebar);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") { e.preventDefault(); onToggleKey(); } };
    window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey);
  }, []);
  const [phoneNew, setPhoneNew] = useState(false); // phones: the "New" tab's sheet
  // On small screens the sidebar is an overlay: close it after picking a page.
  const closeIfOverlay = () => { if (!isDesktop()) setSidebar(false); };
  // The counter screen is full-bleed: it has its own blue band with Home, search and the register chips.
  const bare = path.startsWith("/pos");
  // Phones have no POS: any link to it opens the same thing on the bill screen. On capture, before the link's own click.
  const router = useRouter();
  useEffect(() => {
    if (!phoneBill) return;
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.<HTMLAnchorElement>('a[href="/pos"], a[href^="/pos?"]');
      if (!a || a.target === "_blank" || !onPhone()) return;
      e.preventDefault();
      router.push(phoneSaleHref(new URL(a.href).searchParams));
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [phoneBill, router]);
  // A screen opened from the POS (More › Other screens) keeps a "Back to POS" bar until the user goes back or closes it.
  const [fromPos, setFromPos] = useState(false);
  useEffect(() => {
    let v = false;
    try { if (bare) sessionStorage.removeItem(POS_RETURN); else v = sessionStorage.getItem(POS_RETURN) === "1"; } catch { /* ignore */ }
    const t = setTimeout(() => setFromPos(v), 0);
    return () => clearTimeout(t);
  }, [bare, path]);
  const dropPosReturn = () => { try { sessionStorage.removeItem(POS_RETURN); } catch { /* ignore */ } setFromPos(false); };
  return (
    <div className="app-shell relative flex h-dvh flex-col overflow-hidden">
      {!bare && <Header nav={nav} quickNew={quickNew} current={current} business={business} location={location} user={user} roles={roles} signOut={signOut} home={home} ai={ai} clock={clock} myHr={myHr}
        sidebarOpen={sidebar} onToggleSidebar={toggleSidebar} />}
      {/* phones: the bar names the page, not the shop. Most pages bring their own (title, back, +); this one is for the rest (docs/24 §4) */}
      {!bare && <div data-shell-header="" className="relative z-20 shrink-0 sm:hidden"><PhoneBar title={pageName(nav, current, path)} right={ai ? <AiButton /> : undefined} /></div>}
      {!bare && fromPos && (
        <div data-phone={phoneBill ? "hide" : undefined} className="flex h-11 shrink-0 items-center gap-2 border-b border-[#c9d9f8] bg-brand-soft px-2 sm:px-3">
          <Link href="/pos" className="flex h-9 items-center gap-1.5 rounded-lg bg-brand px-3.5 text-[14.5px] font-semibold text-white active:opacity-90">
            <Icon name="back" className="h-4 w-4" />Back to POS
          </Link>
          <span className="min-w-0 flex-1 truncate text-[13px] text-ink-soft max-sm:hidden">Opened from the counter</span>
          <button type="button" onClick={dropPosReturn} aria-label="Hide" className="ml-auto grid h-9 w-9 place-items-center rounded-lg text-ink-soft hover:bg-white"><Icon name="x" className="h-4 w-4" /></button>
        </div>
      )}
      {orderAlert && <OrderAlert config={orderAlert} />}
      <div className="relative flex min-h-0 flex-1">
        {sidebar && !bare && (
          <div className="flex max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:z-40 max-lg:shadow-xl" onClick={(e) => { if ((e.target as HTMLElement).closest("a")) closeIfOverlay(); }}>
            <Sidebar nav={nav} current={current} autoFocus={focusSearch} onNavigate={closeIfOverlay} who={{ business, location, user }} phone={{ signOut, myHr, clock, back: phoneBill && home?.back?.href === "/pos" ? null : home?.back ?? null, bill: phoneBill }} />
          </div>
        )}
        {sidebar && !bare && <button aria-label="Close menu" className="absolute inset-0 z-30 bg-black/20 lg:hidden" onClick={() => setSidebar(false)} />}
        <main className="min-w-0 flex-1 overflow-auto p-3 sm:p-4">
          {notice && (
            <Link href="/settings/subscription" className={`mb-2 block rounded-lg border px-3 py-2 text-[13.5px] font-medium ${notice.tone === "error" ? "border-[#f3c6c6] bg-stop-soft text-stop" : notice.tone === "warn" ? "border-[#f3c6c6] bg-stop-soft text-stop" : "border-[#c9d9f8] bg-brand-soft text-accent-2"}`}>{notice.text}</Link>
          )}
          {children}
        </main>
      </div>
      {!bare && <BottomTabs phoneBill={phoneBill} nav={nav} current={current} home={home?.href ?? "/dashboard"} menuOpen={sidebar} onMenu={toggleSidebar} onNew={quickNew.length ? () => { setSidebar(false); setPhoneNew(true); } : undefined} />}
      <PhoneTables />
      {phoneNew && <NewPanel items={phoneBill ? quickNew.filter((q) => q.href !== "/pos") : quickNew} onClose={() => setPhoneNew(false)} />}
      <QuickWindows allowed={quickHrefs} />
      <Dock />
      {video && <VideoDock scope={video} />}
      <BluetoothPrinting />
      <Hotkeys />
      <KeySheet allowed={quickHrefs} />
      <ToastHost />
      <Suspense fallback={null}><NavigationProgress /></Suspense>
    </div>
  );
}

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

function UserMenu({ user, roles, location, signOut, myHr }: { user: string; roles: string; location: string; signOut: () => Promise<void>; myHr?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const initials = user.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  return (
    <div ref={ref} className="relative flex">
      <button onClick={() => setOpen((o) => !o)} title={user} aria-expanded={open}
        className={`my-2 flex items-center gap-1.5 rounded-full py-0.5 pr-1.5 pl-0.5 transition-colors ${open ? "bg-white/20" : "hover:bg-white/10"}`}>
        <span className="flex h-[30px] w-[30px] items-center justify-center rounded-full bg-white text-[12px] font-bold text-brand">{initials}</span>
        <Icon name="chevron" className={`h-3.5 w-3.5 text-white/70 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {/* Closing on click must skip the form: unmounting it here clears the button's form owner before the
          browser submits, so the sign-out action never runs. The redirect to /login unmounts the shell anyway. */}
      {open && (
        <div className="menu menu-right !top-full !min-w-64 text-ink" onClick={(e) => { if (!(e.target as HTMLElement).closest("form")) setOpen(false); }}>
          <div className="flex items-center gap-2.5 px-2.5 py-2">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-soft text-[12px] font-bold text-brand">{initials}</span>
            <div className="min-w-0"><div className="truncate font-semibold">{user}</div><div className="truncate text-[12.5px] text-ink-soft">{roles}</div></div>
          </div>
          <div className="!flex !justify-start !gap-2 px-2.5 pb-2 text-[12.5px] text-ink-soft"><Icon name="pin" className="h-3.5 w-3.5" />{location}</div>
          <hr className="my-1 border-line-soft" />
          {myHr && <Link href="/my-hr" className="!text-ink"><span className="flex items-center gap-2"><Icon name="users" className="h-4 w-4 text-ink-soft" />My HR — payslips &amp; leave</span></Link>}
          <Link href="/settings" className="!text-ink"><span className="flex items-center gap-2"><Icon name="cog" className="h-4 w-4 text-ink-soft" />Settings</span></Link>
          <ConnectionSwitch variant="menu" />
          <form action={signOut}><button className="flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-stop hover:bg-stop-soft"><Icon name="logout" />Sign out</button></form>
        </div>
      )}
    </div>
  );
}

type HeaderProps = { nav: NavGroup[]; quickNew: Quick[]; current: string | null; business: string; location: string; user: string; roles: string; signOut: () => Promise<void>; sidebarOpen: boolean; onToggleSidebar: () => void; home?: Props["home"]; ai?: boolean; clock?: boolean; myHr?: boolean };

function Header({ nav, quickNew, current, business, location, user, roles, signOut, sidebarOpen, onToggleSidebar, home, ai, clock, myHr }: HeaderProps) {
  const [open, setOpen] = useState<string | null>(null);
  const ref = useDismiss(open !== null, () => setOpen(null));
  const [newOpen, setNewOpen] = useState(false);
  // Alt+N opens the New panel from anywhere (Option+N on a Mac types "˜", so match the physical key).
  useEffect(() => {
    if (!quickNew.length) return;
    const onKey = (e: KeyboardEvent) => { if (e.altKey && e.code === "KeyN" && !e.ctrlKey && !e.metaKey) { e.preventDefault(); setOpen(null); setNewOpen(true); } };
    window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey);
  }, [quickNew.length]);
  // Menus that don't fit go under "More" (each module turned on adds one; at 1366 px they ran under Actions and
  // pushed the frame sideways). A hidden copy of the tabs gives their widths; the nav takes the free space.
  const navRef = useRef<HTMLElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(nav.length);
  // until the first fit the tabs stay invisible: the server's page has every tab, and they ran under AI / Actions
  const [fitted, setFitted] = useState(false);
  useLayoutEffect(() => {
    const el = navRef.current, m = measureRef.current;
    if (!el || !m) return;
    const calc = () => {
      const w = [...m.children].map((c) => (c as HTMLElement).offsetWidth + 2);
      const more = w.pop() ?? 90;
      const avail = el.clientWidth;
      if (!avail) return; // hidden below xl: the sidebar has the links
      let sum = w.reduce((a, b) => a + b, 0);
      setFitted(true);
      if (sum <= avail) { setFit(w.length); return; }
      let k = w.length;
      while (k > 0 && sum + more > avail) { k--; sum -= w[k]!; }
      setFit(k);
    };
    calc();
    // the nav narrows when a button joins the right side (Clock in loads after the page); the hidden copy widens when
    // the web font arrives — either way fit again
    const ro = new ResizeObserver(calc);
    ro.observe(el); ro.observe(m);
    let live = true;
    void document.fonts?.ready.then(() => { if (live) calc(); });
    return () => { live = false; ro.disconnect(); };
  }, [nav]);
  const shown = nav.slice(0, fit), extra = nav.slice(fit);
  const tab = (active: boolean, isOpen = false) =>
    `relative flex items-center gap-1 whitespace-nowrap px-2 text-[14px] xl:px-3 xl:text-[14.5px] font-medium transition-colors ${isOpen ? "bg-brand-2 text-white" : active ? "bg-white/15 font-semibold text-white shadow-[inset_0_-3px_0_#fff]" : "text-white/80 hover:bg-white/10 hover:text-white"}`;
  return (
    <header ref={ref} className="relative z-50 flex max-sm:hidden h-[52px] shrink-0 items-stretch gap-0.5 bg-brand px-2 text-white select-none">
      <button onClick={onToggleSidebar} title="Menu (Ctrl+B)" aria-label="Toggle menu" aria-pressed={sidebarOpen}
        className={`my-2 flex w-9 items-center justify-center rounded-md transition-colors ${sidebarOpen ? "bg-white/20 text-white" : "text-white/85 hover:bg-white/10 hover:text-white"}`}>
        <Icon name="menu" className="h-5 w-5" />
      </button>
      <Link href={home?.href ?? "/dashboard"} title={`${business} · ${location}`} className="mr-2 flex min-w-0 items-center gap-2.5 pl-1">
        <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-lg bg-white text-[16px] font-bold text-brand">{business.trim().charAt(0).toUpperCase() || "B"}</span>
        <span className="min-w-0 leading-tight">
          <span className="block max-w-48 truncate text-[15px] font-semibold text-white">{business}</span>
          <span className="flex max-w-48 items-center gap-1 truncate text-[12.5px] text-white/70"><Icon name="pin" className="h-3 w-3 shrink-0" />{location}</span>
        </span>
      </Link>
      {home?.back && (
        <Link href={home.back.href} className="my-2 mr-1 inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-white px-3 text-[14px] font-semibold text-brand hover:bg-white/90" title={`Back to the ${home.back.label}`}>
          <Icon name="back" className="h-4 w-4" />Back to {home.back.label}
        </Link>
      )}
      <span className="my-3 hidden w-px bg-white/15 xl:block" />
      {/* Below xl (tablets, small laptops) the same links live in the ☰ sidebar: at 1024 px the tabs ran under Actions. */}
      {/* no overflow clipping here: the dropdown menus are absolutely positioned inside the tabs */}
      <div ref={measureRef} aria-hidden className="pointer-events-none invisible absolute left-0 top-0 flex h-0 overflow-hidden">
        {nav.map((g) => <span key={g.title} className={tab(false)}>{g.title}{!(g.items.length === 1 && !g.items[0]?.soon) && <Icon name="chevron" className="h-3.5 w-3.5" />}</span>)}
        <span className={tab(false)}>More<Icon name="chevron" className="h-3.5 w-3.5" /></span>
      </div>
      <nav ref={navRef} className={`hidden min-w-0 flex-1 items-stretch gap-0.5 xl:flex ${fitted ? "" : "invisible"}`}>
        {shown.map((g) => {
          const active = g.items.some((i) => i.href === current);
          // A group with a single (built) item needs no dropdown — the title links straight to it.
          const only = g.items.length === 1 && !g.items[0]?.soon ? g.items[0] : undefined;
          if (only) return (
            <Link key={g.title} href={only.href} onClick={() => setOpen(null)} onMouseEnter={() => open && setOpen(null)} aria-current={active ? "page" : undefined} className={tab(active)}>
              {g.title}{only.badge && <UnreadBadge onBlue />}
            </Link>
          );
          const isOpen = open === g.title;
          return (
            <div key={g.title} className="relative flex">
              <button onClick={() => setOpen(isOpen ? null : g.title)} onMouseEnter={() => open && setOpen(g.title)} aria-expanded={isOpen} className={tab(active, isOpen)}>
                {g.title}<Icon name="chevron" className={`h-3.5 w-3.5 opacity-70 transition-transform ${isOpen ? "rotate-180" : ""}`} />
              </button>
              {isOpen && (
                <div className="menu !top-full !rounded-t-none text-ink" onClick={() => setOpen(null)}>
                  {g.items.map((i) => i.soon
                    ? <span key={i.href}><span className="flex items-center gap-2"><Icon name={i.icon} className="h-4 w-4" />{i.label}</span><em className="not-italic text-[10px]">soon</em></span>
                    : <Link key={i.href} href={i.href} aria-current={i.href === current ? "page" : undefined} className={i.href === current ? "!bg-brand-soft font-semibold !text-accent-2" : ""}>
                        <span className="flex items-center gap-2.5"><Icon name={i.icon} className={`h-[18px] w-[18px] ${i.href === current ? "text-accent" : "text-ink-soft"}`} />{i.label}{i.badge && <UnreadBadge />}{i.href === "/sales/orders" && <NewOrdersBadge />}</span>{i.hotkey && <span className="kbd text-ink-soft">{i.hotkey}</span>}
                      </Link>)}
                </div>
              )}
            </div>
          );
        })}
        {extra.length > 0 && (() => {
          const isOpen = open === "__more";
          const active = extra.some((g) => g.items.some((i) => i.href === current));
          return (
            <div className="relative flex">
              <button onClick={() => setOpen(isOpen ? null : "__more")} onMouseEnter={() => open && setOpen("__more")} aria-expanded={isOpen} className={tab(active, isOpen)}>
                More<Icon name="chevron" className={`h-3.5 w-3.5 opacity-70 transition-transform ${isOpen ? "rotate-180" : ""}`} />
              </button>
              {isOpen && (
                <div className="menu menu-right !top-full !rounded-t-none max-h-[calc(100vh-70px)] overflow-auto text-ink" onClick={() => setOpen(null)}>
                  {extra.map((g, gi) => (
                    <div key={g.title} className={gi ? "mt-1 border-t border-line pt-1" : ""}>
                      <div className="px-2.5 pb-0.5 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink-soft">{g.title}</div>
                      {g.items.filter((i) => !i.soon).map((i) => (
                        <Link key={i.href + i.label} href={i.href} aria-current={i.href === current ? "page" : undefined} className={i.href === current ? "!bg-brand-soft font-semibold !text-accent-2" : ""}>
                          <span className="flex items-center gap-2.5"><Icon name={i.icon} className={`h-[18px] w-[18px] ${i.href === current ? "text-accent" : "text-ink-soft"}`} />{i.label}{i.badge && <UnreadBadge />}{i.href === "/sales/orders" && <NewOrdersBadge />}</span>{i.hotkey && <span className="kbd text-ink-soft">{i.hotkey}</span>}
                        </Link>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })()}
      </nav>
      <div className="ml-auto flex shrink-0 items-stretch gap-1.5 pl-1">
        {ai && <AiButton />}
        {clock && <ClockButton />}
        {quickNew.length > 0 && (
          <button onClick={() => { setOpen(null); setNewOpen(true); }} aria-haspopup="dialog" aria-expanded={newOpen} title="All actions (Alt+N)"
            className={`my-[7px] flex items-center gap-1.5 rounded-lg border px-2.5 text-[14.5px] font-semibold transition-colors ${newOpen ? "border-white bg-white text-brand" : "border-white/20 bg-white/10 text-white hover:bg-white/20"}`}>
            <Icon name="apps" className="h-[18px] w-[18px]" /><span className="hidden sm:inline">Actions</span><Icon name="chevron" className="hidden h-3.5 w-3.5 opacity-70 sm:block" />
          </button>
        )}
        {newOpen && <NewPanel items={quickNew} onClose={() => setNewOpen(false)} />}
        <UserMenu user={user} roles={roles} location={location} signOut={signOut} myHr={myHr} />
      </div>
    </header>
  );
}

function Sidebar({ nav, current, autoFocus, onNavigate, who, phone }: { /** phones have no top band: what sits there on a PC is at the end of this menu */ phone: { /** no POS on phones */ bill?: boolean; signOut: () => Promise<void>; myHr?: boolean; clock?: boolean; back: { href: string; label: string } | null }; nav: NavGroup[]; current: string | null; autoFocus: boolean; onNavigate: () => void; who: { business: string; location: string; user: string } }) {
  const router = useRouter();
  // Lazy init from localStorage after mount to avoid hydration mismatch (server renders all groups open).
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [hydrated, setHydrated] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLElement>(null);
  useEffect(() => {
    let saved: Record<string, boolean> = {};
    try { saved = JSON.parse(localStorage.getItem("nav.collapsed") ?? "{}"); } catch { /* ignore */ }
    const t = setTimeout(() => { setCollapsed(saved); setHydrated(true); }, 0);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => { if (autoFocus) input.current?.focus(); }, [autoFocus]);
  // Keep the current page in sight: centred when the menu opens (and again once the saved collapsed groups apply),
  // and brought into view when another page is picked. Only the menu's own list scrolls — never the page.
  const opened = useRef(true);
  const searching = q.trim() !== "";
  useLayoutEffect(() => {
    const box = list.current;
    const el = box?.querySelector<HTMLElement>('a[aria-current="page"]');
    if (!box || !el || searching) return;
    const top = el.offsetTop, bottom = top + el.offsetHeight;
    if (opened.current) box.scrollTop = top - (box.clientHeight - el.offsetHeight) / 2;
    else if (top < box.scrollTop) box.scrollTop = top - 8;
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight + 8;
    if (hydrated) opened.current = false;
  }, [current, hydrated, searching]);
  const toggle = (t: string) => setCollapsed((c) => { const n = { ...c, [t]: !c[t] }; try { localStorage.setItem("nav.collapsed", JSON.stringify(n)); } catch { /* ignore */ } return n; });

  // Search: match the item or its group ("inventory" lists every inventory page); groups ignore their collapsed state.
  const term = q.trim().toLowerCase();
  const shown = term
    ? nav.map((g) => ({ ...g, items: g.items.filter((i) => !i.soon && (i.label.toLowerCase().includes(term) || g.title.toLowerCase().includes(term))) })).filter((g) => g.items.length)
    : nav;
  const hits = term ? shown.flatMap((g) => g.items) : [];
  const go = (href: string) => { setQ(""); onNavigate(); if (!openQuickHref(href)) router.push(href); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter") { const h = hits[active]; if (h) { e.preventDefault(); go(h.href); } }
    else if (e.key === "Escape") { e.stopPropagation(); if (q) setQ(""); else input.current?.blur(); } // never the page's Esc = back
  };

  let n = -1;
  return (
    <aside className="flex w-[224px] shrink-0 flex-col border-r border-line bg-white text-[14px] max-sm:w-[min(300px,86vw)] max-sm:text-[15px]">
      {/* Phones: the drawer says whose app it is (the top band has no room for it) */}
      <div className="bg-brand px-4 pt-3 pb-3 text-white sm:hidden">
        <span className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-white text-[17px] font-bold text-brand">{who.business.trim().charAt(0).toUpperCase() || "B"}</span>
        <b className="mt-2 block truncate text-[17px] font-semibold">{who.business}</b>
        <span className="block truncate text-[13px] text-white/75">{who.user} · {who.location}</span>
        {phone.clock && <div className="mt-1 -mb-1"><ClockButton phone /></div>}
      </div>
      <div className="border-b border-line-soft p-2">
        <label className="flex h-9 items-center gap-1.5 rounded-lg border border-line bg-white px-2 focus-within:border-accent focus-within:ring-[3px] focus-within:ring-accent/15">
          <Icon name="search" className="h-3.5 w-3.5 shrink-0 text-ink-soft" />
          <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setActive(0); }} onKeyDown={onKey}
            placeholder="Search menu…" aria-label="Search menu" className="h-full min-w-0 flex-1 bg-transparent !outline-none placeholder:text-ink-soft/70" />
          {q && <button onClick={() => { setQ(""); input.current?.focus(); }} aria-label="Clear search" className="rounded p-0.5 text-ink-soft hover:bg-line-soft hover:text-ink"><Icon name="x" className="h-3.5 w-3.5" /></button>}
        </label>
      </div>
      <nav ref={list} className="relative min-h-0 flex-1 overflow-auto py-1.5">
        {term && hits.length === 0 && <p className="px-4 py-6 text-center text-ink-soft">No menu item matches &ldquo;{q}&rdquo;</p>}
        {shown.map((g) => {
          const hasActive = g.items.some((i) => i.href === current);
          const open = !!term || !hydrated || !collapsed[g.title] || hasActive;
          return (
            <div key={g.title} className="mb-0.5 px-2">
              <button onClick={() => toggle(g.title)} disabled={!!term} className="flex w-full items-center gap-1 rounded px-2 pt-2 pb-0.5 text-[12px] font-semibold text-ink-soft hover:text-ink disabled:hover:text-ink-soft">
                {!term && <span className={`inline-block text-[9px] transition-transform ${open ? "rotate-90" : ""}`}>▶</span>}{g.title}
              </button>
              {open && g.items.map((i) => {
                const here = i.href === current;
                const hit = term ? ++n === active : false;
                return i.soon
                  ? <div key={i.href} className="flex h-8 items-center gap-2.5 rounded-md px-2 text-[#a1a7b0] max-sm:h-11" title="Coming soon"><Icon name={i.icon} className="h-[17px] w-[17px]" />{i.label}</div>
                  : <Link key={i.href} href={i.href} data-phone={phone.bill && i.href === "/pos" ? "hide" : undefined} onClick={() => setQ("")} aria-current={here ? "page" : undefined}
                      className={`flex h-8 items-center gap-2.5 rounded-md px-2 font-medium max-sm:h-11 ${here ? "bg-brand-soft font-semibold text-accent-2 shadow-[inset_3px_0_0_var(--color-accent)]" : hit ? "bg-sel text-accent-2 ring-1 ring-accent/30" : "text-ink hover:bg-zebra"}`}>
                      <Icon name={i.icon} className={`h-[17px] w-[17px] ${here || hit ? "text-accent" : "text-ink-soft"}`} /><Highlight text={i.label} term={term} />{i.badge && <UnreadBadge />}{i.href === "/sales/orders" && <NewOrdersBadge />}
                    </Link>;
              })}
            </div>
          );
        })}
        {!term && (
          <div className="mx-2 mt-2 border-t border-line-soft pt-2 sm:hidden">
            {phone.back && <Link href={phone.back.href} className="flex h-11 items-center gap-2.5 rounded-md px-2 font-medium text-ink"><Icon name="back" className="h-[17px] w-[17px] text-ink-soft" />Back to {phone.back.label}</Link>}
            <ConnectionSwitch variant="menu" />
            <form action={phone.signOut}><button className="flex h-11 w-full items-center gap-2.5 rounded-md px-2 text-left font-medium text-stop active:bg-stop-soft"><Icon name="logout" className="h-[17px] w-[17px]" />Sign out</button></form>
          </div>
        )}
      </nav>
      <div className="border-t border-line-soft px-3 py-1.5 text-[12px] text-ink-soft max-sm:hidden">{term && hits.length > 0 ? <><span className="kbd">↑</span><span className="kbd">↓</span> move, <span className="kbd">Enter</span> open</> : <><span className="kbd">Ctrl+B</span> hides this menu</>}</div>
    </aside>
  );
}

/** Where the three middle tabs may go, most used first; a user gets the first three they can open. */
const TAB_PLACES: Array<{ href: string; label: string; icon: string }> = [
  { href: "/pos", label: "Sell", icon: "pos" },
  { href: "/repairs", label: "Repairs", icon: "adjust" },
  { href: "/sales", label: "Bills", icon: "invoice" },
  { href: "/sales/orders", label: "Orders", icon: "orders" },
  { href: "/rentals", label: "Rentals", icon: "calendar" },
  { href: "/used-devices", label: "Devices", icon: "layers" },
  { href: "/contacts/customers", label: "Customers", icon: "users" },
  { href: "/products", label: "Products", icon: "box" },
  { href: "/purchases", label: "Purchases", icon: "truck" },
  { href: "/expenses", label: "Expenses", icon: "expense" },
  { href: "/my-hr", label: "My HR", icon: "users" },
];
/**
 * Phones only (< 640 px): New (every action, in a sheet), the three places this user works in most, and More (= the ☰
 * drawer with everything else). Home is the logo in the blue bar (docs/24 §4).
 */
function BottomTabs({ phoneBill, nav, current, home, menuOpen, onMenu, onNew }: { phoneBill: boolean; nav: NavGroup[]; current: string | null; home: string; menuOpen: boolean; onMenu: () => void; onNew?: () => void }) {
  const has = (href: string) => nav.some((g) => g.items.some((i) => i.href === href && !i.soon));
  const tabs = TAB_PLACES.filter((t) => has(t.href)).slice(0, 3).map((t) => (phoneBill && t.href === "/pos" ? { ...t, href: "/sales/new" } : t));
  const tab = "flex h-[58px] flex-1 flex-col items-center justify-center gap-0.5 text-[11.5px] font-medium";
  return (
    <nav aria-label="Main" className="relative z-40 flex shrink-0 border-t border-line bg-white pb-[env(safe-area-inset-bottom)] sm:hidden">
      {onNew
        ? <button type="button" onClick={onNew} aria-haspopup="dialog" className={`${tab} text-ink-soft`}><span className="grid h-[26px] w-[26px] place-items-center rounded-full bg-accent text-white"><Icon name="plus" className="h-4 w-4" /></span>New</button>
        : <Link href={home} className={`${tab} text-ink-soft`}><Icon name="home" className="h-[22px] w-[22px]" />Home</Link>}
      {tabs.map((t) => {
        const on = t.href === current && !menuOpen;
        return (
          <Link key={t.href} href={t.href} aria-current={on ? "page" : undefined} className={`relative ${tab} ${on ? "font-semibold text-accent" : "text-ink-soft"}`}>
            <Icon name={t.icon} className="h-[22px] w-[22px]" />{t.label}{t.href === "/sales/orders" && <NewOrdersBadge className="absolute left-1/2 top-1 ml-1.5" />}
          </Link>
        );
      })}
      <button type="button" onClick={onMenu} aria-expanded={menuOpen} className={`${tab} ${menuOpen ? "font-semibold text-accent" : "text-ink-soft"}`}>
        <Icon name="menu" className="h-[22px] w-[22px]" />More
      </button>
    </nav>
  );
}

/** Bold the matched part of a menu label. */
function Highlight({ text, term }: { text: string; term: string }) {
  const at = term ? text.toLowerCase().indexOf(term) : -1;
  if (at < 0) return <>{text}</>;
  return <>{text.slice(0, at)}<mark className="rounded-sm bg-brand-soft text-inherit">{text.slice(at, at + term.length)}</mark>{text.slice(at + term.length)}</>;
}

/**
 * Global keys. Pages opt in with data-hotkey="new|search|cancel|save|minimise"; tables with data-href rows become clickable.
 * While a quick window is open (data-hotkey-scope) the keys act inside it, not on the page under it.
 */
function Hotkeys() {
  const router = useRouter();
  useEffect(() => {
    const scope = (): Element | Document => [...document.querySelectorAll("[data-hotkey-scope]")].at(-1) ?? document;
    const click = (sel: string) => { const el = scope().querySelector<HTMLElement>(`[data-hotkey="${sel}"]`); if (el) { el.click(); return true; } return false; };
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      const inField = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName);
      if (e.key === "F2") { if (click("new")) e.preventDefault(); }
      else if (e.key === "F4" && !window.location.pathname.startsWith("/pos")) { if (document.querySelector('a[href="/pos"]')) { e.preventDefault(); router.push("/pos"); } }
      else if (e.key === "F3" || (e.key === "/" && !inField)) { const s = scope().querySelector<HTMLInputElement>('[data-hotkey="search"]'); if (s) { e.preventDefault(); s.focus(); s.select(); } }
      else if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyM") { if (click("minimise")) e.preventDefault(); } // not Ctrl+M: the desktop app's Window menu minimises the whole program with it on Windows
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        const f = (e.target as HTMLElement).closest("form") ?? scope().querySelector("form[data-hotkey-form]");
        // screens without a form (Make payment): their Save button
        if (!f) { const b = scope().querySelector<HTMLButtonElement>('[data-hotkey="save"]'); if (b) { e.preventDefault(); if (!b.disabled) b.click(); } return; }
        if (f) { e.preventDefault(); /* Save greyed out = nothing to save yet: Ctrl+S does what a click would */ if (f.querySelector("[type=submit]") && !f.querySelector("[type=submit]:not(:disabled)")) return; (f as HTMLFormElement).requestSubmit(); } }
      // a page's own letter keys (P print, S share, R return…; 1–6 the Home start keys): a button marked data-key="p", only when nothing else has the keyboard
      else if (/^[a-z0-9]$/i.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && !inField && !(e.target as HTMLElement).isContentEditable && scope() === document
        && !document.querySelector("[aria-modal='true'], [role='menu']")) {
        for (const w of document.querySelectorAll<HTMLElement>(`[data-key="${e.key.toLowerCase()}"]`)) {
          const b = w.matches("a,button") ? w : w.querySelector<HTMLElement>("a[href],button:not(:disabled)");
          if (b && b.offsetParent !== null) { e.preventDefault(); b.click(); break; }
        }
      }
      else if (e.key === "Escape") { if (inField && (e.target as HTMLElement).closest("form")) (e.target as HTMLElement).blur(); else if (click("cancel")) e.preventDefault(); /* else Chrome's Esc "close request" shuts a confirm the click just opened */ else if (!window.location.pathname.startsWith("/pos") && scope() === document) router.back(); } // the POS owns Esc (clear cart / close sheet): leaving would lose the cart
    };
    const onRow = (e: MouseEvent) => {
      const t = e.target as HTMLElement; if (t.closest("a,button,input,select,label,dialog")) return;
      const tr = t.closest<HTMLElement>("tr[data-href], [data-card-href]"); const href = tr?.dataset.href ?? tr?.dataset.cardHref; if (href) router.push(href);
    };
    window.addEventListener("keydown", onKey); document.addEventListener("click", onRow);
    return () => { window.removeEventListener("keydown", onKey); document.removeEventListener("click", onRow); };
  }, [router]);
  return null;
}
