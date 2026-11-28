"use client";
import { useRouter } from "next/navigation";
import { useDock, dock } from "@/lib/dock";
import { QUICK_ICON, QUICK_TITLE, quickWindows, useQuickWindows } from "@/lib/quick-windows";
import { Icon } from "./icons";

/**
 * Minimised screens wait here, at the bottom of the page, and come back where they were when tapped.
 * Two kinds: whole editors minimised off their page (lib/dock.ts, kept for the browser tab) and quick windows
 * (lib/quick-windows.ts — Receive / Make payment, Add expense — kept while the page is open).
 * Only shown while something is minimised, so it takes no space otherwise.
 */
export function Dock() {
  const items = useDock();
  const wins = useQuickWindows().filter((w) => w.minimised);
  const router = useRouter();
  if (!items.length && !wins.length) return null;
  const open = (id: string, href: string) => router.push(`${href}${href.includes("?") ? "&" : "?"}restore=${id}`);
  const tile = (key: string, icon: string, title: string, subtitle: string | undefined, onOpen: () => void, onDiscard: () => void) => (
    <div key={key} className="flex h-[46px] shrink-0 items-center gap-2 rounded-[10px] border border-line bg-white pr-1.5 pl-2 hover:border-accent focus-within:border-accent">
      <button onClick={onOpen} className="flex items-center gap-2 rounded-md text-left focus-visible:outline-2 focus-visible:outline-accent" title="Open where you left off">
        <span className="flex h-[30px] w-[30px] items-center justify-center rounded-lg bg-brand-soft text-brand"><Icon name={icon} className="h-[17px] w-[17px]" /></span>
        <span className="leading-tight"><b className="block whitespace-nowrap text-[13.5px] font-semibold">{title}</b>{subtitle && <span className="block whitespace-nowrap text-[12px] text-ink-soft">{subtitle}</span>}</span>
      </button>
      <button onClick={() => { if (confirm(`Discard "${title}"? It was not saved.`)) onDiscard(); }} aria-label={`Discard ${title}`} title="Discard" className="ml-1 flex h-6 w-6 items-center justify-center rounded-full text-ink-soft hover:bg-stop-soft hover:text-stop"><Icon name="x" className="h-3 w-3" /></button>
    </div>
  );
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-2.5 z-[145] max-sm:bottom-[72px] flex justify-center px-3">
      <div className="pointer-events-auto flex max-w-full items-center gap-1.5 overflow-x-auto rounded-[14px] border border-brand/15 bg-white/75 p-1.5 shadow-[0_10px_30px_rgba(11,61,145,.22)] backdrop-blur-xl animate-[pop_.15s_ease-out]" role="toolbar" aria-label="Minimised screens">
        <span className="shrink-0 px-2 text-[12.5px] text-ink-soft">Minimised</span>
        {wins.map((w) => tile(w.id, QUICK_ICON[w.kind], QUICK_TITLE[w.kind], w.subtitle, () => quickWindows.restore(w.id), () => quickWindows.close(w.id)))}
        {items.map((i) => tile(i.id, i.icon, i.title, i.subtitle, () => open(i.id, i.href), () => dock.remove(i.id)))}
      </div>
    </div>
  );
}
