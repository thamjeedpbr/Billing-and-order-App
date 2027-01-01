"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Icon } from "@/components/shell/icons";

export type HubGroup = { title: string; icon?: string; items: Array<{ href: string; label: string; desc: string }> };

/**
 * A page of links in group cards with a find box over all of them (Settings, Reports). Keys: F3 find, Enter in the box
 * opens the first match, ↑/↓ move between the links, Enter opens one.
 */
export function LinkHub({ groups, placeholder, initial = "" }: { groups: HubGroup[]; placeholder: string; /** text already in the find box (a link like /reports?find=Repairs) */ initial?: string }) {
  const [q, setQ] = useState(initial);
  const [only, setOnly] = useState(""); // phones: one group at a time
  const router = useRouter();
  const box = useRef<HTMLDivElement>(null);
  const f = q.trim().toLowerCase();
  const shown = groups
    .map((g) => ({ ...g, items: f ? g.items.filter((i) => `${g.title} ${i.label} ${i.desc}`.toLowerCase().includes(f)) : g.items }))
    .filter((g) => g.items.length && (f || !only || g.title === only));
  const links = () => [...(box.current?.querySelectorAll<HTMLAnchorElement>("a[data-hub]") ?? [])];
  const step = (e: React.KeyboardEvent, from: number) => {
    const all = links();
    const to = e.key === "ArrowDown" ? from + 1 : from - 1;
    if (to < 0) { e.preventDefault(); box.current?.querySelector<HTMLInputElement>("input")?.focus(); return; }
    if (all[to]) { e.preventDefault(); all[to].focus(); }
  };
  return (
    <div ref={box} className="flex flex-col gap-3">
      <div className="relative max-w-[420px] max-sm:max-w-none max-sm:rounded-2xl max-sm:border max-sm:border-line max-sm:bg-white max-sm:p-2 max-sm:shadow-[var(--shadow)]">
        <Icon name="search" className="pointer-events-none absolute left-2.5 max-sm:left-5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} data-hotkey="search" aria-label="Find"
          onKeyDown={(e) => {
            if (e.key === "Enter") { const a = links()[0]; if (a) { e.preventDefault(); router.push(a.getAttribute("href")!); } }
            else if (e.key === "ArrowDown") step(e, -1);
          }}
          className="h-[34px] w-full rounded-lg border border-line bg-white pl-8 pr-3 text-[13.5px] max-sm:h-12 max-sm:rounded-xl max-sm:border-0 max-sm:bg-app max-sm:pl-10 max-sm:text-[16px] outline-none focus:border-accent focus:ring-2 focus:ring-accent/15" />
      </div>
      {!f && groups.length > 2 && (
        <div className="-mx-3 -my-0.5 flex gap-1.5 overflow-x-auto px-3 [scrollbar-width:none] sm:hidden" role="group" aria-label="Show">
          {["", ...groups.map((g) => g.title)].map((t) => <button key={t} type="button" aria-pressed={only === t} onClick={() => setOnly(t)} className={`h-9 shrink-0 rounded-full border px-3.5 text-[14px] font-medium ${only === t ? "border-accent bg-accent text-white" : "border-line bg-white text-ink"}`}>{t || "All"}</button>)}
        </div>
      )}
      {shown.length === 0 && <p className="text-[13px] text-ink-soft">Nothing matches “{q}”.</p>}
      <div className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3">
        {shown.map((g) => (
          <section key={g.title} className="overflow-hidden rounded-[10px] border border-line bg-white max-sm:rounded-2xl">
            <h2 className="flex h-9 items-center gap-2 border-b border-line-soft bg-zebra px-3 text-[13.5px] font-semibold text-ink">
              {g.icon && <span className="flex h-6 w-6 items-center justify-center rounded-md bg-brand-soft text-brand"><Icon name={g.icon} className="h-[15px] w-[15px]" /></span>}
              {g.title}
              <span className="ml-auto text-[12px] font-normal text-ink-soft">{g.items.length}</span>
            </h2>
            <ul>
              {g.items.map((i) => (
                <li key={i.href} className="border-b border-line-soft last:border-b-0">
                  <Link href={i.href} data-hub="" title={i.desc || undefined}
                    onKeyDown={(e) => { if (e.key === "ArrowDown" || e.key === "ArrowUp") step(e, links().indexOf(e.currentTarget)); }}
                    className="group flex items-center gap-2 px-3 py-1.5 outline-none max-sm:py-2.5 hover:bg-sel focus-visible:bg-sel focus-visible:shadow-[inset_3px_0_0_var(--color-brand)]">
                    <span className="min-w-0 flex-1 truncate text-[13.5px] max-sm:text-[15px]">
                      <span className="font-medium text-ink group-hover:text-brand group-focus-visible:text-brand">{i.label}</span>
                      {i.desc && <span className="text-[12px] text-ink-soft max-sm:block max-sm:truncate max-sm:text-[13px]"><span className="max-sm:hidden"> · </span>{i.desc}</span>}
                    </span>
                    <Icon name="chevron" className="h-4 w-4 shrink-0 -rotate-90 text-ink-soft" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
