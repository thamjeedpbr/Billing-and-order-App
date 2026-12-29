"use client";
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Alert, Button, Checkbox, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { groupLabel, priceKey, readPrice, samePrice, shownPrice, tidyName, usedForItem, type PriceKey } from "@/lib/repair-price-shape";
import type { RepairIssue, RepairPriceRow } from "@/lib/services/repair-prices";
import { removeIssueAction, saveIssueAction } from "@/app/(app)/repairs/prices/actions";
import { badPrice, DEFAULTS, useRepairPrices } from "./RepairPriceEdits";

/** A sheet from the right; the whole screen on phones. Esc closes the top one. */
function Panel({ title, onClose, footer, children, over = false }: { title: string; onClose: () => void; footer: ReactNode; children: ReactNode; /** opened from another panel */ over?: boolean }) {
  // before the app's own Esc (back a page); a changed price takes the first Esc to put itself back
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || (!over && document.querySelector("[data-panel-over]")) || (e.target instanceof HTMLElement && e.target.dataset.edited)) return;
      e.preventDefault(); e.stopPropagation(); onClose();
    };
    window.addEventListener("keydown", k, true); return () => window.removeEventListener("keydown", k, true);
  }, [onClose, over]);
  return createPortal( // on <body>: inside the page the top bar would cover it
    <div data-panel-over={over || undefined} className={`fixed inset-0 ${over ? "z-[155]" : "z-[150]"} flex justify-end bg-title/40`} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section role="dialog" aria-modal="true" aria-label={title} className="flex h-full w-[620px] max-w-full flex-col bg-white shadow-[0_16px_48px_rgba(16,24,40,.3)]">
        <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-line-soft pl-4 text-[15px] font-semibold"><span className="min-w-0 truncate">{title}</span>
          <button type="button" aria-label="Close" onClick={onClose} className="h-12 w-12 text-[18px] text-ink-soft hover:bg-zebra hover:text-ink">×</button></header>
        <div className="phone-form flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 text-[14px]">{children}</div>
        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line-soft px-4 py-3 max-sm:pb-[max(.75rem,env(safe-area-inset-bottom))]">{footer}</footer>
      </section>
    </div>, document.body);
}

/** One price box: grey = what is used while it is empty, yellow = not saved yet. ↑ ↓ Enter move along its column. */
export function PriceCell({ r, k, row, col, label, big = false }: { r: RepairPriceRow; k: PriceKey; row: number; col: number; label: string; big?: boolean }) {
  const p = useRepairPrices();
  const v = p.price(r, k), edited = p.priceEdited(r, k), invalid = badPrice(v);
  const move = (el: HTMLInputElement, dr: number) => {
    const next = (el.closest("table, ul") ?? document).querySelector<HTMLInputElement>(`input[data-pcell="${row + dr}:${col}"]`);
    if (next) { next.focus(); next.select(); }
  };
  return (
    <input value={v} inputMode="decimal" aria-label={label} data-pcell={`${row}:${col}`} data-edited={edited || undefined} placeholder={p.usual(r, k) || "—"} disabled={!p.rights.change || p.removed(r)}
      title={invalid ? "Not a price" : edited ? "Changed, not saved yet (Esc puts it back)" : undefined}
      onChange={(e) => p.setPrice(r, k, e.target.value)} onFocus={(e) => e.target.select()}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === "ArrowDown") { e.preventDefault(); move(e.currentTarget, 1); }
        else if (e.key === "ArrowUp") { e.preventDefault(); move(e.currentTarget, -1); }
        else if (e.key === "Escape" && edited) { e.preventDefault(); e.stopPropagation(); p.revert(r, k); }
      }}
      className={["rounded-md border px-2 text-right text-ink tabular-nums outline-none placeholder:text-ink-soft focus:border-brand focus:ring-2 focus:ring-brand/20 disabled:border-transparent disabled:bg-transparent", big ? "h-8 w-full min-w-[68px] text-[14px] max-sm:h-11 max-sm:px-1.5 max-sm:text-[16px]" : "h-7 w-[92px] text-[13px]",
        invalid ? "border-red-400 bg-red-50 text-red-800" : edited ? "border-amber-400 bg-amber-100 font-semibold" : "border-line bg-white"].join(" ")} />
  );
}

/** One model: its issues down, the price groups across. A new model also gets its item, brand and name here. */
export function ModelPanel() {
  const p = useRepairPrices(), { options: o, rights, open: r } = p;
  const [adding, setAdding] = useState(false);
  if (!r) return null;
  const fresh = r.id < 0, defaults = r.id === DEFAULTS, removed = p.removed(r);
  const issues = o.charges.filter((c) => usedForItem(c, r.category));
  const item = o.categories.find((c) => c.key === r.category)?.name ?? r.category;
  const close = () => { if (fresh && !tidyName(r.name) && !Object.values(r.prices).some(Boolean)) p.dropNew(r.id); p.setOpen(null); };
  const canSave = p.hasEdits && !p.problem && !p.saving;
  return (<>
    <Panel title={fresh ? "Add model" : defaults ? `Default charges for ${item}` : `${r.brand} ${p.name(r)}`} onClose={close} footer={<>
      {p.problem && p.hasEdits && !(fresh && (!tidyName(r.brand) || !tidyName(r.name))) && <span className="mr-auto text-[13px] text-stop" role="status">{p.problem}</span>}
      {!fresh && !defaults && rights.remove && <Button type="button" variant="ghost" className={`mr-auto ${removed ? "" : "!text-stop"}`} onClick={() => p.toggleRemove(r)}>{removed ? "Keep this model" : "Remove model"}</Button>}
      <Button type="button" variant="secondary" onClick={close}>{p.hasEdits ? "Back" : "Close"}</Button>
      <Button type="button" disabled={!canSave} onClick={() => void p.save()}>{p.saving ? "Saving…" : "Save changes"}</Button>
    </>}>
      {fresh ? (
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2 sm:col-span-1"><Field label="Item"><Select value={r.category} onChange={(e) => p.setNew(r.id, { category: e.target.value })}>{o.categories.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}</Select></Field></div>
          <div className="col-span-2 sm:col-span-1"><Field label="Brand"><Input value={r.brand} list="repair-brands-p" maxLength={80} placeholder="Pick or type a new brand" autoComplete="off" autoFocus={!r.brand} onChange={(e) => p.setNew(r.id, { brand: e.target.value })} /></Field></div>
          <div className="col-span-2"><Field label="Model"><Input value={r.name} maxLength={120} placeholder="iPhone 16" autoComplete="off" autoFocus={!!r.brand} onChange={(e) => p.setNew(r.id, { name: e.target.value })} /></Field></div>
          <datalist id="repair-brands-p">{o.brands.map((b) => <option key={b.id} value={b.name} />)}</datalist>
        </div>
      ) : defaults ? <p className="text-[13px] text-ink-soft">Every model uses these until it gets its own price.</p>
        : rights.rename && !removed && <Field label="Model name"><Input value={p.name(r)} maxLength={120} onChange={(e) => p.setName(r, e.target.value)} /></Field>}
      {removed && <Alert>This model is removed when you save. Old repair jobs keep it.</Alert>}
      {rights.see && !removed && <>
        {!defaults && <p className="text-[13px] text-ink-soft">Leave a box empty to use the grey price.</p>}
        {issues.length > 0 ? <div className="overflow-x-auto rounded-lg border border-line"><table className="dt dt-plain">
          <thead><tr><th className="sticky left-0 z-[2] bg-white">Issue</th>{o.groups.map((g) => <th key={g.id} className="num max-sm:!pl-1">{groupLabel(g)}</th>)}</tr></thead>
          <tbody>{issues.map((c, i) => <tr key={c.id}><td className="sticky left-0 z-[1] min-w-[150px] bg-white !py-1 font-medium max-sm:min-w-[100px] max-sm:!pr-1">{c.name}</td>{o.groups.map((g, n) => <td key={g.id} className="num !px-1.5 !py-1 max-sm:!px-1"><PriceCell r={r} k={priceKey(c.id, g.id)} row={i} col={n} label={`${c.name}, ${groupLabel(g)}`} big /></td>)}</tr>)}</tbody>
        </table></div> : <p className="text-[13px] text-ink-soft">No issues for {item} yet.</p>}
        {rights.charges && <Button type="button" variant="secondary" className="self-start" onClick={() => setAdding(true)}>+ Add issue</Button>}
      </>}
    </Panel>
    {adding && <IssuePanel item={r.category} over onClose={() => setAdding(false)} />}
  </>);
}

/** Add or change one issue: its name, the items it is used for, and the default charge of each price group. Saved at once. */
export function IssuePanel({ issue, item, onClose, over = false }: { issue?: RepairIssue; /** ticked on a new issue */ item: string; onClose: () => void; over?: boolean }) {
  const p = useRepairPrices(), { options: o, rights } = p, router = useRouter();
  const now = (g: number) => (issue ? p.price(p.defaults, priceKey(issue.id, g)) : "");
  const [name, setName] = useState(issue?.name ?? ""), [every, setEvery] = useState(issue?.onNewJobs ?? false);
  const [items, setItems] = useState<string[]>(issue ? issue.usedFor ?? o.categories.map((c) => c.key) : [item]);
  const [amounts, setAmounts] = useState<Record<number, string>>(() => Object.fromEntries(o.groups.map((g) => [g.id, now(g.id)])));
  const [busy, setBusy] = useState(false), [sure, setSure] = useState(false), [err, setErr] = useState<string | null>(null);
  const all = o.categories.every((c) => items.includes(c.key)), wrong = Object.values(amounts).some(badPrice), words = issue ? [] : (o.words[item] ?? []).filter((w) => !o.charges.some((c) => c.name.toLowerCase() === w.toLowerCase())).slice(0, 14);
  const fail = (e: { message: string; fieldErrors?: Record<string, string[]> }) => setErr(Object.values(e.fieldErrors ?? {})[0]?.[0] ?? e.message);
  const save = async () => {
    if (busy || wrong || !tidyName(name) || !items.length) return;
    setBusy(true); setErr(null);
    const typed = rights.change ? Object.fromEntries(o.groups.map((g) => [g.id, (readPrice(amounts[g.id]) as { value: string }).value || null] as const)
      .filter(([g, v]) => (issue ? !samePrice(v ?? "", shownPrice(o.defaults[priceKey(issue.id, g)])) : v != null))) : {};
    const r = await saveIssueAction({ id: issue?.id ?? null, name, usedFor: all ? null : items, onNewJobs: every, defaults: typed });
    setBusy(false);
    if (!r.ok) { fail(r.error); return; }
    p.took(Object.fromEntries(Object.entries(typed).map(([g, v]) => [priceKey(r.data.id, Number(g)), shownPrice(v)])));
    toast(issue ? "Issue saved" : `${r.data.name} added`); router.refresh(); onClose();
  };
  const remove = async () => {
    setBusy(true); const r = await removeIssueAction({ id: issue!.id }); setBusy(false);
    if (!r.ok) { fail(r.error); return; }
    toast(`${r.data.name} removed`); p.took(Object.fromEntries(o.groups.map((g) => [priceKey(issue!.id, g.id), ""]))); router.refresh(); onClose();
  };
  return (
    <Panel title={issue ? "Edit issue" : "Add issue"} onClose={onClose} over={over} footer={<>
      {issue && (sure ? <Button type="button" variant="danger" className="mr-auto" disabled={busy} onClick={() => void remove()}>Yes, remove</Button> : <Button type="button" variant="ghost" className="mr-auto !text-stop" onClick={() => setSure(true)}>Remove issue</Button>)}
      <Button type="button" variant="secondary" onClick={onClose}>Back</Button>
      <Button type="button" disabled={busy || wrong || !tidyName(name) || !items.length} onClick={() => void save()}>{busy ? "Saving…" : "Save issue"}</Button>
    </>}>
      <form data-hotkey-form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field label="Issue"><Input value={name} maxLength={60} placeholder="Display change" autoFocus onChange={(e) => setName(e.target.value)} /></Field>
        {words.length > 0 && !name && <div className="flex flex-wrap items-center gap-1.5 text-[13px]"><span className="text-ink-soft">From your What&apos;s wrong list:</span>
          {words.map((w) => <button key={w} type="button" onClick={() => setName(w)} className="h-8 rounded-md border border-line px-2.5 hover:bg-sel max-sm:h-10">{w}</button>)}</div>}
        <fieldset><legend className="mb-1.5 text-[13.5px] font-medium text-ink-soft">Used for</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <Checkbox label="All items" checked={all} onChange={(e) => setItems(e.target.checked ? o.categories.map((c) => c.key) : [])} />
            {o.categories.map((c) => <Checkbox key={c.key} label={c.name} checked={items.includes(c.key)} onChange={(e) => setItems((xs) => (e.target.checked ? [...xs, c.key] : xs.filter((x) => x !== c.key)))} />)}
          </div></fieldset>
        {rights.see && <fieldset disabled={!rights.change}><legend className="mb-1.5 text-[13.5px] font-medium text-ink-soft">Default charge</legend>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{o.groups.map((g) => <Field key={g.id} label={groupLabel(g)}><Input inputMode="decimal" value={amounts[g.id] ?? ""} placeholder={g.id ? (amounts[0] ? `${amounts[0]} (Normal)` : "Same as Normal") : "0"}
            className={`text-right tabular-nums ${badPrice(amounts[g.id] ?? "") ? "!border-stop" : ""}`} onChange={(e) => setAmounts((a) => ({ ...a, [g.id]: e.target.value }))} /></Field>)}</div>
          <p className="mt-1.5 text-[12.5px] text-ink-soft">Every model uses this until it gets its own price. Tax is included.</p></fieldset>}
        <Checkbox label="Add on every new job (like Labour or Diagnosis)" checked={every} onChange={(e) => setEvery(e.target.checked)} />
        {sure && <Alert>Remove {issue!.name} with its prices for every model? Old jobs and bills keep it.</Alert>}
        {err && <Alert>{err}</Alert>}
        <button type="submit" hidden />
      </form>
    </Panel>
  );
}
