"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { QUICK_ICON, QUICK_PATH, QUICK_TITLE, openQuickHref, quickWindows, useQuickWindows, type QuickKind, type QuickWin } from "@/lib/quick-windows";
import { quickExpenseSetup, quickMoneySetup, type QuickExpenseSetup } from "@/lib/services/quick-windows";
import type { QuickMoneySetup } from "@/lib/services/money-setup";
import { SimpleMoney } from "@/components/money/SimpleMoney";
import { ExpenseForm } from "@/components/expenses/ExpenseForm";
import { useConfirm } from "@/components/ui/useConfirm";
import { Icon } from "./icons";

/**
 * Receive payment, Make payment and Add expense as pop-up windows over the current page (docs/modules/payments.md ›
 * Quick windows). Any in-app link to /money/receive, /money/pay or /expenses/new opens the window instead of the page
 * (?contact=<id> picks that person). A window minimises into the dock (Alt+M) and comes back as it was left;
 * Esc or ✕ closes it, asking first when something is typed. Reload, a new tab or a bookmark still open the full page.
 *
 * Keys: Alt+R Receive payment · Alt+P Make payment · Alt+X Add expense, from any page.
 */
export function QuickWindows({ allowed }: { allowed: string[] }) {
  const wins = useQuickWindows();
  const path = usePathname();
  const allowRef = useRef(allowed);
  useEffect(() => { allowRef.current = allowed; }, [allowed]);

  // in-app links to the three pages open the window
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download") || a.dataset.page != null) return;
      // preventDefault only: Next's <Link> then doesn't navigate, and the Actions panel / sidebar still close on the click
      if (openQuickHref(a.href)) e.preventDefault();
    };
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || document.querySelector("dialog[open]")) return;
      const kind: QuickKind | null = e.code === "KeyR" ? "receive" : e.code === "KeyP" ? "pay" : e.code === "KeyX" ? "expense" : null;
      // only what the user may open: it is in their Actions list
      if (!kind || !allowRef.current.includes(Object.keys(QUICK_PATH).find((p) => QUICK_PATH[p] === kind)!) && !quickWindows.list().some((w) => w.kind === kind)) return;
      e.preventDefault(); quickWindows.open(kind);
    };
    // capture: before Next's <Link> handles the click
    document.addEventListener("click", onClick, true); window.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("click", onClick, true); window.removeEventListener("keydown", onKey); };
  }, []);

  // a link followed from inside a window (Open their account, Many payments at once): the window steps aside
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    for (const w of quickWindows.list()) if (!w.minimised) { if (w.dirty) quickWindows.minimise(w.id); else quickWindows.close(w.id); }
  }, [path]);

  if (!wins.length) return null;
  return <>{wins.map((w) => <QuickWindowView key={w.id} win={w} />)}</>;
}

type Setup = { kind: "money"; o: Extract<QuickMoneySetup, { ok: true }> } | { kind: "expense"; o: QuickExpenseSetup } | { kind: "error"; text: string };

function QuickWindowView({ win }: { win: QuickWin }) {
  const { ask, confirmDialog } = useConfirm();
  const box = useRef<HTMLDivElement>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);

  useEffect(() => {
    let live = true;
    const load = win.kind === "expense"
      ? quickExpenseSetup().then((o): Setup => (o ? { kind: "expense", o } : { kind: "error", text: "You are not allowed to add expenses." }))
      : quickMoneySetup(win.kind === "receive" ? "in" : "out", win.contactId).then((o): Setup => (!o ? { kind: "error", text: "You are not allowed to record payments." } : o.ok ? { kind: "money", o } : { kind: "error", text: o.error }));
    load.then((s) => { if (live) setSetup(s); }, () => { if (live) setSetup({ kind: "error", text: "Could not reach the server. Check the connection and try again." }); });
    return () => { live = false; };
  }, [win.kind, win.contactId]);

  // once drawn: the screen's own autofocus field, else its first control (never the header's buttons)
  useEffect(() => {
    if (!setup) return;
    requestAnimationFrame(() => {
      const body = box.current?.querySelector<HTMLElement>("[data-window-body]");
      if (!body || body.contains(document.activeElement)) return;
      body.querySelector<HTMLElement>("[autofocus],input:not([type=hidden]),button,select,textarea")?.focus();
    });
  }, [setup]);

  // back from the dock: focus where the user was
  const wasMin = useRef(win.minimised);
  useEffect(() => {
    if (wasMin.current && !win.minimised) requestAnimationFrame(() => (lastFocus.current?.isConnected ? lastFocus.current : box.current?.querySelector<HTMLElement>("input,button,select,textarea"))?.focus());
    wasMin.current = win.minimised;
  }, [win.minimised]);

  const minimise = useCallback(() => {
    lastFocus.current = box.current?.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    quickWindows.minimise(win.id);
  }, [win.id]);
  const close = useCallback(async () => {
    if (win.dirty && !(await ask({ title: `Close ${QUICK_TITLE[win.kind].toLowerCase()}?`, message: "What you typed here is not saved. Minimise keeps it in the dock instead.", confirmLabel: "Close without saving" }))) return;
    quickWindows.close(win.id);
  }, [win.dirty, win.id, win.kind, ask]);
  const onState = useCallback((s: { dirty: boolean; subtitle?: string }) => quickWindows.patch(win.id, s), [win.id]);

  // keep Tab inside the window
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Tab" || !box.current) return;
    const f = [...box.current.querySelectorAll<HTMLElement>("a[href],button:not(:disabled),input:not(:disabled):not([type=hidden]),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex='-1'])")].filter((el) => el.offsetParent !== null);
    if (!f.length) return;
    const i = f.indexOf(document.activeElement as HTMLElement);
    if (e.shiftKey && i <= 0) { e.preventDefault(); f.at(-1)!.focus(); }
    else if (!e.shiftKey && (i === -1 || i === f.length - 1)) { e.preventDefault(); f[0]!.focus(); }
  };

  const title = QUICK_TITLE[win.kind];
  const full = win.kind === "expense" ? { href: "/expenses/new", label: "Full expense page" } : { href: `/money?tab=${win.kind === "receive" ? "receive" : "pay"}`, label: "Many payments at once" };
  return (
    <div data-hotkey-scope={win.minimised ? undefined : ""} hidden={win.minimised} className="fixed inset-0 z-[140] overflow-y-auto bg-title/40 p-4 pt-[4vh] max-sm:p-0 animate-[fade-in_.12s_ease-out]"
      onMouseDown={(e) => { if (e.target === e.currentTarget) { if (win.dirty) minimise(); else quickWindows.close(win.id); } }}>
      {confirmDialog}
      <div ref={box} role="dialog" aria-modal="true" aria-label={title} onKeyDown={onKeyDown}
        className={`mx-auto max-w-full rounded-xl border border-line bg-app shadow-[0_20px_60px_rgba(16,24,40,.35)] max-sm:min-h-full max-sm:rounded-none max-sm:border-0 ${win.kind === "receive" ? "w-[1040px]" : "w-[1180px]"}`}>
        <header className="sticky top-0 z-10 flex h-12 items-center gap-2.5 rounded-t-xl border-b border-line bg-white px-3 max-sm:rounded-none">
          <span className="flex h-[30px] w-[30px] items-center justify-center rounded-lg bg-brand-soft text-brand"><Icon name={QUICK_ICON[win.kind]} className="h-[17px] w-[17px]" /></span>
          <h2 className="truncate text-[17px] font-semibold tracking-tight">{title}</h2>
          <span className="flex-1" />
          <Link href={full.href} data-page="" className="text-[13.5px] font-semibold text-accent hover:underline max-sm:hidden">{full.label}</Link>
          <span className="hidden gap-3 pl-2 text-[12px] text-ink-soft xl:flex"><span><span className="kbd">Alt+M</span> Minimise</span><span><span className="kbd">Esc</span> Close</span></span>
          <button type="button" onClick={minimise} data-hotkey="minimise" title="Keep this in the dock and go back to the page (Alt+M)" aria-label="Minimise"
            className="flex h-[34px] items-center gap-1.5 rounded-lg border border-line bg-white px-2.5 text-[13.5px] font-medium text-ink-soft hover:border-accent hover:text-ink">
            <Icon name="minimise" className="h-4 w-4" /><span className="max-sm:hidden">Minimise</span>
          </button>
          <button type="button" onClick={() => void close()} data-hotkey="cancel" title="Close (Esc)" aria-label="Close" className="flex h-[34px] w-[34px] items-center justify-center rounded-lg text-ink-soft hover:bg-zebra hover:text-ink">
            <Icon name="x" className="h-4 w-4" />
          </button>
        </header>
        <div data-window-body="" className="p-4 pb-20 max-sm:p-3 max-sm:pb-24">
          {!setup && <p className="py-16 text-center text-[14px] text-ink-soft">Loading</p>}
          {setup?.kind === "error" && <p className="py-16 text-center text-[14px] text-stop">{setup.text}</p>}
          {setup?.kind === "money" && <SimpleMoney {...setup.o} win={{ onDone: () => quickWindows.close(win.id), onState }} />}
          {setup?.kind === "expense" && (
            <ExpenseForm categories={setup.o.categories} locations={setup.o.locations} methods={setup.o.methods} accounts={setup.o.accounts} defaultLocationId={setup.o.defaultLocationId} sym={setup.o.sym}
              canPay={setup.o.canPay} canAddKind={setup.o.canAddKind} win={{ onDone: () => quickWindows.close(win.id), onCancel: () => void close(), onState }} />
          )}
        </div>
      </div>
    </div>
  );
}
