"use client";
import { useRouter } from "next/navigation";
import { useDock, dock } from "@/lib/dock";
import { Icon } from "./icons";

/**
 * Minimised screens wait here, at the bottom of the page, and come back where they were when tapped.
 * Only shown while something is minimised, so it takes no space otherwise.
 */
export function Dock() {
  const items = useDock();
  const router = useRouter();
  if (!items.length) return null;
  const open = (id: string, href: string) => router.push(`${href}${href.includes("?") ? "&" : "?"}restore=${id}`);
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-2.5 z-40 max-sm:bottom-[72px] flex justify-center px-3">
      <div className="pointer-events-auto flex max-w-full items-center gap-1.5 overflow-x-auto rounded-[14px] border border-brand/15 bg-white/75 p-1.5 shadow-[0_10px_30px_rgba(11,61,145,.22)] backdrop-blur-xl animate-[pop_.15s_ease-out]" role="toolbar" aria-label="Minimised screens">
        <span className="shrink-0 px-2 text-[12.5px] text-ink-soft">Minimised</span>
        {items.map((i) => (
          <div key={i.id} className="flex h-[46px] shrink-0 items-center gap-2 rounded-[10px] border border-line bg-white pr-1.5 pl-2 hover:border-accent">
            <button onClick={() => open(i.id, i.href)} className="flex items-center gap-2 text-left" title="Open where you left off">
              <span className="flex h-[30px] w-[30px] items-center justify-center rounded-lg bg-brand-soft text-brand"><Icon name={i.icon} className="h-[17px] w-[17px]" /></span>
              <span className="leading-tight"><b className="block whitespace-nowrap text-[13.5px] font-semibold">{i.title}</b>{i.subtitle && <span className="block whitespace-nowrap text-[12px] text-ink-soft">{i.subtitle}</span>}</span>
            </button>
            <button onClick={() => { if (confirm(`Discard "${i.title}"? It was not saved.`)) dock.remove(i.id); }} aria-label={`Discard ${i.title}`} title="Discard" className="ml-1 flex h-6 w-6 items-center justify-center rounded-full text-ink-soft hover:bg-stop-soft hover:text-stop"><Icon name="x" className="h-3 w-3" /></button>
          </div>
        ))}
      </div>
    </div>
  );
}
