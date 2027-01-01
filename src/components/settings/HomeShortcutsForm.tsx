"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Card } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Icon } from "@/components/shell/icons";
import { GripIcon, useDragOrder } from "@/lib/use-drag-order";
import { DEFAULT_HOME_SHORTCUTS, MAX_HOME_SHORTCUTS } from "@/lib/home-shortcuts";
import { saveHomeShortcutsAction } from "@/app/(app)/settings/home-shortcuts/actions";

type Item = { href: string; label: string; desc: string; icon: string; group: string; /** its module is switched on */ on: boolean };

/** Settings › Home shortcuts: the chosen ones in order (drag, or the arrows) beside everything that can be added. */
export function HomeShortcutsForm({ initial, all }: { initial: string[]; all: Item[] }) {
  const router = useRouter();
  const [chosen, setChosen] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const drag = useDragOrder(chosen, setChosen, (h) => h);
  const by = new Map(all.map((x) => [x.href, x]));
  const same = (a: string[], b: string[]) => a.join("\n") === b.join("\n");
  const full = chosen.length >= MAX_HOME_SHORTCUTS;
  const groups = [...new Set(all.map((x) => x.group))].map((g) => ({ title: g, items: all.filter((x) => x.group === g && x.on && !chosen.includes(x.href)) })).filter((g) => g.items.length);
  const save = () => start(async () => {
    setErr(null);
    const r = await saveHomeShortcutsAction({ shortcuts: chosen });
    if (r.ok) { setSaved(chosen); toast("Home shortcuts saved"); router.refresh(); }
    else setErr(r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(" ") : r.error.message);
  });
  return (
    <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
      <Card>
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="font-bold">On Home <span className="font-normal text-ink-soft">{chosen.length} of {MAX_HOME_SHORTCUTS}</span></h2>
          {!same(chosen, DEFAULT_HOME_SHORTCUTS) && <button type="button" className="text-[13px] text-accent hover:underline max-sm:min-h-11" onClick={() => setChosen(DEFAULT_HOME_SHORTCUTS)}>Use the standard six</button>}
        </div>
        <ol className="flex flex-col gap-1.5">
          {chosen.map((h, i) => {
            const x = by.get(h);
            if (!x) return null;
            return (
              <li key={h} {...drag.rowProps(i)} className={`flex h-[52px] items-center gap-2.5 rounded-lg border border-line px-2.5 ${drag.dragging === h ? "opacity-40" : drag.over === h ? "bg-brand-soft" : "bg-white"}`}>
                <span {...drag.handleProps(i)} className="text-ink-soft max-sm:hidden"><GripIcon /></span>
                <span className="kbd shrink-0">{i + 1}</span>
                <span className="shrink-0 text-brand"><Icon name={x.icon} className="h-5 w-5" /></span>
                <span className="min-w-0 flex-1 leading-tight">
                  <b className="block truncate text-[14px] font-semibold">{x.label}</b>
                  <span className="block truncate text-[12.5px] text-ink-soft">{x.on ? x.desc : "Hidden: its module is off"}</span>
                </span>
                <span className="flex shrink-0">
                  <Mini title={`Move ${x.label} up`} onClick={() => drag.moveBy(i, -1)} disabled={i === 0}>↑</Mini>
                  <Mini title={`Move ${x.label} down`} onClick={() => drag.moveBy(i, 1)} disabled={i === chosen.length - 1}>↓</Mini>
                  <Mini title={`Remove ${x.label}`} onClick={() => setChosen(chosen.filter((c) => c !== h))}><Icon name="x" /></Mini>
                </span>
              </li>
            );
          })}
          {!chosen.length && <li className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-[13px] text-ink-soft">Add at least one shortcut.</li>}
        </ol>
        <p className="mt-2 text-[12.5px] text-ink-soft">The first one is the blue button. On phones, New bill shows in place of Sell at counter.</p>
        {err && <div className="mt-2"><Alert>{err}</Alert></div>}
        <div className="mt-3 flex justify-end"><Button type="button" onClick={save} disabled={busy || !chosen.length || same(chosen, saved)} hotkey="Ctrl+S" data-hotkey="save">{busy ? "Saving…" : "Save"}</Button></div>
      </Card>
      <Card>
        <h2 className="font-bold">Add a shortcut</h2>
        <p className="mb-2 text-[12.5px] text-ink-soft">{full ? `Home has room for ${MAX_HOME_SHORTCUTS}. Remove one to add another.` : "Repair, rental and other modules show here while they are switched on."}</p>
        {groups.map((g) => (
          <section key={g.title} className="mb-3 last:mb-0">
            <h3 className="mb-1 text-[12.5px] font-semibold text-ink-soft">{g.title}</h3>
            <div className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-3">
              {g.items.map((x) => (
                <button key={x.href} type="button" disabled={full} onClick={() => setChosen([...chosen, x.href])} aria-label={`Add ${x.label}`}
                  className="flex h-[52px] min-w-0 items-center gap-2.5 rounded-lg border border-line bg-white px-2.5 text-left hover:border-accent disabled:opacity-50 disabled:hover:border-line">
                  <span className="shrink-0 text-brand"><Icon name={x.icon} className="h-5 w-5" /></span>
                  <span className="min-w-0 flex-1 leading-tight"><b className="block truncate text-[14px] font-semibold">{x.label}</b><span className="block truncate text-[12.5px] text-ink-soft">{x.desc}</span></span>
                  <span className="shrink-0 text-accent"><Icon name="plus" /></span>
                </button>
              ))}
            </div>
          </section>
        ))}
      </Card>
    </div>
  );
}

function Mini({ title, onClick, disabled, children }: { title: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return <button type="button" title={title} aria-label={title} onClick={onClick} disabled={disabled} className="inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-soft hover:bg-sel hover:text-ink disabled:opacity-30 max-sm:h-11 max-sm:w-10">{children}</button>;
}
