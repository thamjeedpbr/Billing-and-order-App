"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CustomerOption } from "@/lib/services/sale-options";
import { Button, Input } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { PointsTag } from "@/components/loyalty/PointsTag";
import { PhoneInput } from "@/components/phone/PhoneInput";
import type { PartyKind } from "@/lib/services/party-options";

export const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?";
const digits = (s: string) => s.replace(/\D/g, "");

/**
 * Customer picker for the bill's side panel: the chosen customer as a card (who, mobile, what they owe) with a
 * Change button; opening it shows a search box (name or mobile), Walk-in pinned first, every match with its
 * balance, and, when nothing matches, "Add … as a new customer" which creates and selects them without leaving
 * the bill. Posts the id under `name` (hidden input). Arrow keys, Enter and Esc work in the list.
 * With `searchKind` the list is searched on the server (party-search.ts) and `customers` only needs the ones already
 * on the form (walk-in, the chosen one); a contact picked from the search is handed to `onAdded` so the form keeps it.
 */
const REMOTE_PAGE = 30;
/** The same picker for suppliers (Buy stock): other words, and "you owe" in place of "owes". */
const WORDS = {
  customer: { one: "customer", many: "customers", pick: "Pick a customer", ask: "Who is this bill for?", newTitle: "New customer", namePh: "Customer name", use: "Save and use on this bill", later: "GST number, address and credit limit can be added later from Customers.", none: "No customers yet. Type a name to add one.", owes: "owes", owesLong: "Already owes", held: "Advance held", nameNeeded: "Customer name is required", failed: "Could not add customer" },
  supplier: { one: "supplier", many: "suppliers", pick: "Pick a supplier", ask: "Who did you buy from?", newTitle: "New supplier", namePh: "Supplier name", use: "Save and use on this purchase", later: "GST number and address can be added later from Suppliers.", none: "No suppliers yet. Type a name to add one.", owes: "you owe", owesLong: "You already owe", held: "Advance with them", nameNeeded: "Supplier name is required", failed: "Could not add supplier" },
};

export function CustomerPicker({ customers, value, onChange, onAdded, name = "contactId", sym, priceGroupName, locked, lockedHint, autoOpen, party = "customer", searchKind }: {
  /** search this list on the server instead of filtering `customers` in the browser */
  searchKind?: PartyKind;
  /** who is being picked: a customer (bills) or a supplier (purchases) */
  party?: "customer" | "supplier";
  customers: CustomerOption[];
  value: string;
  onChange: (id: string, customer: CustomerOption | null) => void;
  /** a customer created from the picker — add it to the list the form keeps */
  onAdded: (c: CustomerOption) => void;
  name?: string;
  sym: string;
  priceGroupName?: string | null;
  locked?: boolean;
  lockedHint?: string;
  /** open the search straight away (a new bill with no customer yet) */
  autoOpen?: boolean;
}) {
  const w = WORDS[party];
  // open straight away on a brand-new bill with no customer yet
  const [open, setOpen] = useState(false);
  // not on phones: it would pop the keyboard up over a form the user has not seen yet
  useEffect(() => {
    if (!autoOpen || locked || customers.some((c) => String(c.id) === value) || !window.matchMedia("(min-width: 640px)").matches) return;
    const t = setTimeout(() => setOpen(true), 0); return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [q, setQ] = useState("");
  const [hi, setHi] = useState(0);
  const [adding, setAdding] = useState<null | { name: string; mobile: string }>(null);
  const [saving, setSaving] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const selected = customers.find((c) => String(c.id) === value) ?? null;
  const walkIn = selected?.isDefault ?? false;
  const due = selected && !walkIn ? Number(selected.due) : 0;

  const term = q.trim().toLowerCase();
  // server search: the latest answer for what is typed (older answers that arrive late are dropped)
  const [found, setFound] = useState<{ term: string; rows: CustomerOption[] } | null>(null);
  const asked = useRef(0);
  useEffect(() => {
    if (!searchKind || !open) return;
    const n = ++asked.current;
    const t = setTimeout(async () => {
      try {
        const rows = await (await import("@/lib/services/party-search")).searchPartiesAction(searchKind, term);
        if (n === asked.current) setFound({ term, rows });
      } catch { if (n === asked.current) setFound({ term, rows: [] }); }
    }, term ? 200 : 0);
    return () => clearTimeout(t);
  }, [searchKind, open, term]);
  const searching = !!searchKind && open && found?.term !== term;
  const matches = useMemo(() => {
    const d = digits(term);
    const hit = (c: CustomerOption) => !term || c.name.toLowerCase().includes(term) || (d.length >= 3 && !!c.mobile && digits(c.mobile).includes(d));
    const local = customers.filter(hit);
    let list = local;
    if (searchKind) {
      // what the form already holds (just added, the chosen one) plus the server's matches, once each
      const seen = new Set(local.map((c) => c.id));
      list = [...local, ...(found?.term === term ? found.rows : []).filter((c) => !seen.has(c.id))];
    }
    // Walk-in always first, then the rest as the server ordered them (by name)
    return [...list.filter((c) => c.isDefault), ...list.filter((c) => !c.isDefault)].slice(0, 60);
  }, [customers, term, searchKind, found]);
  const more = !!searchKind && found?.term === term && found.rows.length >= REMOTE_PAGE;
  const exact = term && matches.some((c) => c.name.trim().toLowerCase() === term);
  const canAdd = !!term && !exact && !searching;
  const rows = matches.length + (canAdd ? 1 : 0);

  useEffect(() => { if (open) setTimeout(() => search.current?.focus(), 0); }, [open]);
  const toggle = (next: boolean) => { if (next) { setQ(""); setHi(0); setAdding(null); } setOpen(next); };
  useEffect(() => {
    if (!open) return;
    const click = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node) && !(e.target as Element).closest?.("[data-country-list]")) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("mousedown", click); document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("mousedown", click); document.removeEventListener("keydown", key, true); };
  }, [open]);
  useEffect(() => { root.current?.querySelector(`[data-i="${hi}"]`)?.scrollIntoView({ block: "nearest" }); }, [hi]);

  const pick = (c: CustomerOption) => {
    if (searchKind && !customers.some((x) => x.id === c.id)) onAdded(c);
    onChange(String(c.id), c); toggle(false);
  };
  const startAdd = () => {
    // what was typed becomes the name, or the mobile when it looks like a number
    const d = digits(term);
    setAdding(d.length >= 6 && d.length === term.replace(/[\s+-]/g, "").length ? { name: "", mobile: d } : { name: q.trim(), mobile: "" });
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(h + 1, rows - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); if (hi < matches.length) pick(matches[hi]!); else if (canAdd) startAdd(); }
  };
  const save = async () => {
    if (!adding) return;
    const nm = adding.name.trim(), mob = adding.mobile.trim();
    if (!nm) return toast(w.nameNeeded, "error");
    if (!mob) return toast("Enter the mobile number", "error");
    setSaving(true);
    try {
      const r = party === "supplier"
        ? await (await import("@/lib/services/counter-purchase")).counterAddSupplier({ name: nm, mobile: mob })
        : await (await import("@/lib/services/sales")).quickAddCustomerAction({ name: nm, mobile: mob });
      if (!r.ok) { const msg = r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(", ") : r.error.message; return toast(msg || w.failed, "error"); }
      const c: CustomerOption = { id: r.data.id, name: nm, mobile: mob, isDefault: false, creditLimit: null, due: "0" };
      onAdded(c); pick(c); toast(`${nm} added and selected`);
    } finally { setSaving(false); }
  };

  const Row = ({ c, i }: { c: CustomerOption; i: number }) => {
    const owes = c.isDefault ? 0 : Number(c.due);
    return (
      <button type="button" data-i={i} onMouseMove={() => setHi(i)} onClick={() => pick(c)}
        className={`flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left ${i === hi ? "bg-brand-soft" : "hover:bg-zebra"}`}>
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold ${c.isDefault ? "bg-zebra text-ink-soft" : "bg-brand-soft text-accent-2"}`}>{c.isDefault ? <Icon name="user" className="h-4 w-4" /> : initials(c.name)}</span>
        <span className="min-w-0 flex-1 leading-tight"><span className="block truncate text-[14px] font-medium">{c.name}</span><span className="block truncate text-[12.5px] text-ink-soft">{c.isDefault ? "Cash sale, no account" : c.mobile || "No mobile number"}{Number(c.points ?? 0) !== 0 && <PointsTag points={c.points} min={c.pointsMin} />}</span></span>
        {Math.abs(owes) > 0.005 && <span className="shrink-0 text-right leading-tight"><span className={`block text-[13.5px] font-semibold tabular-nums ${owes > 0 ? "text-accent" : "text-ink"}`}>{fmt(Math.abs(owes), sym)}</span><span className="block text-[11.5px] text-ink-soft">{owes > 0 ? w.owes : "advance"}</span></span>}
        {String(c.id) === value && <Icon name="check" className="h-4 w-4 shrink-0 text-accent" />}
      </button>
    );
  };

  return (
    <div ref={root} className="relative">
      <input type="hidden" name={name} value={value} />
      {/* the chosen customer */}
      <div className="flex items-center gap-2.5">
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[14px] font-semibold ${selected && !walkIn ? "bg-brand-soft text-accent-2" : "bg-zebra text-ink-soft"}`}>
          {selected && !walkIn ? initials(selected.name) : <Icon name="user" className="h-5 w-5" />}
        </span>
        <div className="min-w-0 flex-1 leading-tight">
          <div className="flex items-center gap-1.5"><span className="truncate text-[15px] font-semibold">{selected ? selected.name : w.pick}</span>{priceGroupName && <span className="shrink-0 rounded-md bg-zebra px-1.5 py-0.5 text-[11.5px] font-medium text-ink-soft">{priceGroupName} price</span>}</div>
          <div className="truncate text-[12.5px] text-ink-soft">
            {!selected ? w.ask : walkIn ? "Walk-in customer. Cash sale, no account." : [selected.mobile || "No mobile number", selected.creditLimit ? `Credit limit ${fmt(selected.creditLimit, sym)}` : null].filter(Boolean).join(", ")}{selected && <PointsTag points={selected.points} min={selected.pointsMin} />}
          </div>
        </div>
        {!locked && <Button type="button" variant="secondary" className="!h-[32px] !px-2.5 !text-[13px]" onClick={() => toggle(!open)} title={lockedHint}>{selected ? "Change" : "Choose"}</Button>}
      </div>
      {Math.abs(due) > 0.005 && (
        <div className="mt-1.5 flex items-center justify-between rounded-md bg-zebra px-2.5 py-1 text-[13px]"><span className="text-ink-soft">{due > 0 ? w.owesLong : w.held}</span><span className={`font-semibold tabular-nums ${due > 0 ? "text-accent" : "text-ink"}`}>{fmt(Math.abs(due), sym)}</span></div>
      )}
      {locked && lockedHint && <p className="mt-1 text-[12.5px] text-ink-soft">{lockedHint}</p>}

      {/* search + add */}
      {open && (
        <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-40 rounded-[10px] border border-line bg-white p-1.5 shadow-[0_16px_40px_rgba(11,61,145,.18)] animate-[pop_.1s_ease-out]" role="dialog" aria-label={w.pick}>
          {adding ? (
            <div className="p-1.5">
              <div className="mb-2 flex items-center justify-between"><span className="text-[14px] font-semibold">{w.newTitle}</span><button type="button" onClick={() => setAdding(null)} className="text-[13px] text-accent hover:underline">Back to search</button></div>
              <div className="grid gap-2">
                <Input placeholder={w.namePh} value={adding.name} autoFocus={!adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void save(); } }} />
                <PhoneInput placeholder="Mobile number" defaultValue={adding.mobile} autoFocus={!!adding.name} onPhoneChange={(m) => setAdding((a) => (a ? { ...a, mobile: m } : a))} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void save(); } }} />
                <Button type="button" variant="money" disabled={saving} onClick={() => void save()}>{saving ? "Saving" : w.use}</Button>
                <p className="text-[12.5px] text-ink-soft">{w.later}</p>
              </div>
            </div>
          ) : (
            <>
              <label className="flex h-[38px] items-center gap-2 rounded-lg border border-line bg-white px-2.5 focus-within:border-accent focus-within:ring-[3px] focus-within:ring-accent/15">
                <Icon name="search" className="h-4 w-4 shrink-0 text-ink-soft" />
                <input ref={search} value={q} onChange={(e) => { setQ(e.target.value); setHi(0); }} onKeyDown={onKey} placeholder="Name or mobile number" aria-label={`Search ${w.many}`} className="h-full min-w-0 flex-1 bg-transparent text-[14px] !outline-none placeholder:text-ink-soft/70" />
                {q && <button type="button" onClick={() => { setQ(""); search.current?.focus(); }} aria-label="Clear" className="rounded p-0.5 text-ink-soft hover:bg-zebra hover:text-ink"><Icon name="x" className="h-3.5 w-3.5" /></button>}
              </label>
              <div className="mt-1.5 max-h-[320px] overflow-y-auto">
                {matches.map((c, i) => <Row key={c.id} c={c} i={i} />)}
                {matches.length === 0 && !canAdd && <p className="px-2 py-6 text-center text-[13.5px] text-ink-soft">{searching ? "Searching" : term ? `No ${w.many} match` : w.none}</p>}
                {canAdd && (
                  <button type="button" data-i={matches.length} onMouseMove={() => setHi(matches.length)} onClick={startAdd}
                    className={`mt-1 flex w-full items-center gap-2.5 rounded-md border-t border-line-soft px-2 py-2 text-left text-[14px] font-semibold text-accent ${hi === matches.length ? "bg-brand-soft" : "hover:bg-zebra"}`}>
                    <Icon name="plus" className="h-4 w-4" /><span className="truncate">Add &ldquo;{q.trim()}&rdquo; as a new {w.one}</span>
                  </button>
                )}
              </div>
              <div className="mt-1 flex items-center justify-between border-t border-line-soft px-2 pt-1.5 text-[12px] text-ink-soft">
                <span>{more ? `First ${matches.length} ${w.many}, type to narrow` : matches.length === 1 ? `1 ${w.one}` : `${matches.length} ${w.many}`}{term && !more ? " match" : ""}</span>
                <span><span className="kbd">↑</span> <span className="kbd">↓</span> <span className="kbd">Enter</span> pick, <span className="kbd">Esc</span> close</span>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
