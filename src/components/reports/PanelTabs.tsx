"use client";
import { Children, useState, type ReactNode } from "react";

/** Tabs inside a report's side panel (docs/mockups/pl-by-module.html): the tables are rendered on the server, this only picks one. */
export function PanelTabs({ labels, children }: { labels: string[]; children: ReactNode }) {
  const [i, setI] = useState(0);
  const kids = Children.toArray(children);
  return (
    <div className="mt-4">
      <div role="tablist" className="mb-2 flex gap-1 overflow-x-auto border-b border-line">
        {labels.map((l, k) => (
          <button key={l} type="button" role="tab" aria-selected={k === i} onClick={() => setI(k)}
            className={k === i ? "-mb-px whitespace-nowrap border-b-2 border-accent px-3 py-1.5 text-[13px] font-semibold text-accent" : "whitespace-nowrap px-3 py-1.5 text-[13px] text-ink-soft hover:text-ink"}>{l}</button>
        ))}
      </div>
      {kids[i]}
    </div>
  );
}
