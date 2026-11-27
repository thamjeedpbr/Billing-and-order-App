"use client";
import Link from "next/link";
import { useState } from "react";
import { Icon } from "@/components/shell/icons";

export type SettingsGroup = { title: string; icon: string; items: Array<{ href: string; label: string; desc: string }> };

/** Settings home: a search box over every setting, then one card per group. */
export function SettingsList({ groups }: { groups: SettingsGroup[] }) {
  const [q, setQ] = useState("");
  const f = q.trim().toLowerCase();
  const shown = groups
    .map((g) => ({ ...g, items: f ? g.items.filter((i) => `${g.title} ${i.label} ${i.desc}`.toLowerCase().includes(f)) : g.items }))
    .filter((g) => g.items.length);
  return (
    <div className="flex flex-col gap-3">
      <div className="relative max-w-[420px]">
        <Icon name="search" className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a setting — printers, GST, users…" data-hotkey="search"
          className="h-[38px] w-full rounded-lg border border-line bg-white pl-8 pr-3 text-[14px] outline-none focus:border-accent focus:ring-2 focus:ring-accent/15" />
      </div>
      {shown.length === 0 && <p className="text-[13px] text-ink-soft">No setting matches “{q}”.</p>}
      <div className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3">
        {shown.map((g) => (
          <section key={g.title} className="overflow-hidden rounded-[10px] border border-line bg-white">
            <h2 className="flex items-center gap-2 border-b border-line-soft bg-zebra px-3 py-2 text-[14px] font-semibold text-ink">
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-brand-soft text-brand"><Icon name={g.icon} className="h-[15px] w-[15px]" /></span>
              {g.title}
            </h2>
            <ul>
              {g.items.map((i) => (
                <li key={i.href} className="border-b border-line-soft last:border-b-0">
                  <Link href={i.href} className="group flex items-center gap-2 px-3 py-2 hover:bg-sel">
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13.5px] font-medium text-ink group-hover:text-brand">{i.label}</span>
                      {i.desc && <span className="block truncate text-[12px] text-ink-soft" title={i.desc}>{i.desc}</span>}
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
