"use client";
import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import { counterAddExpenseHead, counterBalance, counterCreditExpense, counterCreditParties, counterExpenseHeads, counterPayment, type CounterCreditParty, type CounterPartyType } from "@/lib/services/counter-money";
import { quickAddCustomerAction } from "@/lib/services/sales";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { useT } from "@/lib/i18n";
import { getAccountsForMethod, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { Sheet } from "../Sheet";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "00", "0", "⌫"] as const;
const ICON: Record<string, string> = { cash: "💵", upi: "📱", card: "💳", bank: "🏦", bank_transfer: "🏦", cheque: "📝" };
type Head = { id: number; name: string };

/**
 * Simple POS › More › Add expense: tap what it was for (tea, transport, rent…), type the amount, a short note, pick how, done.
 * Posts the same paid expense as Pay money › an expense head (counter-money.ts → money voucher → expense document).
 * Two buttons: PAY NOW (out of the drawer by the picked method) or ON CREDIT — nothing leaves the drawer, the expense goes
 * on a customer's, supplier's or staff member's account (expense-credit.ts), the way a credit sale goes on a customer's.
 * ON CREDIT with nobody picked yet asks whose account, then saves.
 */
export function SimpleExpenseSheet({ sym, locationId, methods, accounts, canAddHead = false, canAddCustomer = false, onClose }: {
  sym: string;
  locationId: number;
  methods: PaymentMethodOption[];
  accounts: PaymentAccountOption[];
  /** "+ New" tile — expense.categories.manage. */
  canAddHead?: boolean;
  /** Credit › "+ New customer" (name + phone) — contact.customer.create. */
  canAddCustomer?: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const router = useRouter();
  const [heads, setHeads] = useState<Head[] | null>(null);
  const [today, setToday] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [head, setHead] = useState<Head | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [done, setDone] = useState<{ docNo: string; amount: string; name: string; creditTo: string | null; who: { name: string; staff: boolean } | null } | null>(null);
  const [pending, start] = useTransition();
  // Credit: whose account it goes on
  const [credit, setCredit] = useState(false);
  // the picker's tab (header): everyone, or only customers / suppliers / staff
  const [ptab, setPtab] = useState<CounterPartyType>("all");
  const staffTab: CounterPartyType = head && /salar|wage|staff/i.test(head.name) ? "staff" : ptab;
  const [party, setParty] = useState<CounterCreditParty | null>(null);
  const [picking, setPicking] = useState(false);
  const [pq, setPq] = useState("");
  const [plist, setPlist] = useState<CounterCreditParty[] | null>(null);
  const [addingPerson, setAddingPerson] = useState(false);
  const [newPerson, setNewPerson] = useState({ name: "", mobile: "" });
  // balance of the picked contact, tagged with whose it is so a stale one never shows for the next person
  const [balOf, setBalOf] = useState<{ key: string; v: string } | null>(null);
  const partyKey = party ? `${party.kind}:${party.id}` : "";
  const bal = balOf && balOf.key === partyKey ? new Decimal(balOf.v) : null;

  useEffect(() => {
    if (!picking) return;
    let live = true;
    const h = setTimeout(() => { counterCreditParties(pq, credit, staffTab).then((r) => { if (live) setPlist(r); }).catch(() => { if (live) setPlist([]); }); }, pq ? 200 : 0);
    return () => { live = false; clearTimeout(h); };
  }, [pq, picking, credit, staffTab]);

  useEffect(() => {
    if (party?.kind !== "contact") return;
    let live = true;
    const key = `${party.kind}:${party.id}`;
    counterBalance(party.id, party.side === "customer" ? "in" : "out").then((b) => { if (live && b) setBalOf({ key, v: b.balance }); }).catch(() => {});
    return () => { live = false; };
  }, [party]);

  const load = () => counterExpenseHeads(locationId).then((r) => { setHeads(r.heads); setToday(r.today); }).catch(() => setHeads([]));
  useEffect(() => { load(); }, [locationId]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (heads ?? []).filter((h) => !term || h.name.toLowerCase().includes(term));
  }, [heads, q]);

  const visible = useMemo(() => methods.filter((m) => m.kind !== "credit" && (m.kind === "cash" || getAccountsForMethod(m, accounts).length > 0)), [methods, accounts]);
  const rank = (m: PaymentMethodOption) => ({ cash: 0, upi: 1, card: 2 } as Record<string, number>)[m.kind] ?? 9;
  const ordered = [...visible].sort((a, b) => rank(a) - rank(b));
  const [methodId, setMethodId] = useState<number | null>(ordered[0]?.id ?? null);
  const method = visible.find((m) => m.id === methodId) ?? null;
  const accountFor = (m: PaymentMethodOption) => m.defaultAccountId ?? getAccountsForMethod(m, accounts)[0]?.id ?? null;

  const amount = text === "" ? new Decimal(0) : new Decimal(text);
  const key = (k: string) => setText((v) => (k === "⌫" ? v.slice(0, -1) : v === "0" ? k : (v + k).replace(/^0+(?=\d)/, "")).slice(0, 10));
  const title = t("Add expense");

  const startAdding = () => { setNewName(q.trim()); setAdding(true); };
  const addHead = () => {
    const name = newName.trim();
    if (!name) return toast(t("Enter the name"), "error");
    start(async () => {
      const r = await counterAddExpenseHead({ name });
      if (!r.ok) return toast((r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(", ") : r.error.message) || t("Could not add"), "error");
      setHeads((hs) => (hs?.some((h) => h.id === r.data.id) ? hs : [r.data, ...(hs ?? [])]));
      setHead(r.data);
      setAdding(false);
      setQ("");
    });
  };

  // salary, wages, staff welfare…: the person is a staff member (and has to be picked)
  const staffHead = head ? /salar|wage|staff/i.test(head.name) : false;
  const pickHead = (h: Head) => {
    setHead(h);
    if (/salar|wage|staff/i.test(h.name) && party && party.kind !== "staff") setParty(null);
  };
  const pickParty = (p: CounterCreditParty) => { setParty(p); setPicking(false); setPq(""); if (credit) saveCredit(p); };
  const startAddingPerson = () => {
    // what was typed in the search becomes the phone (digits) or the name
    const typed = pq.trim();
    setNewPerson(/^[+\d\s-]{6,}$/.test(typed) ? { name: "", mobile: typed.replace(/[\s-]/g, "") } : { name: typed, mobile: "" });
    setAddingPerson(true);
  };
  const addPerson = () => {
    const name = newPerson.name.trim(), mobile = newPerson.mobile.trim();
    if (!name) return toast(t("Enter the name"), "error");
    if (!/^\+?\d{6,15}$/.test(mobile)) return toast(t("Enter a valid phone number"), "error");
    start(async () => {
      const r = await quickAddCustomerAction({ name, mobile });
      if (!r.ok) return toast((r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(", ") : r.error.message) || t("Could not add customer"), "error");
      setAddingPerson(false);
      pickParty({ kind: "contact", id: r.data.id, name, sub: mobile, side: "customer" });
    });
  };

  const ready = () => {
    if (!head) { toast(t("Pick what it was for"), "error"); return false; }
    if (amount.lte(0.005)) { toast(t("Enter the amount"), "error"); return false; }
    return true;
  };
  /** ON CREDIT: on the picked person's account; with nobody picked yet, ask whose account first (pickParty saves). */
  const saveCredit = (p: CounterCreditParty | null) => {
    if (!head || !ready()) return;
    if (staffHead && p && p.kind !== "staff") { setParty(null); p = null; }
    if (!p) { setCredit(true); setPicking(true); return; }
    const who = p;
    start(async () => {
      const r = await counterCreditExpense({ expenseCategoryId: head.id, partyKind: who.kind, partyId: who.id, amount: amount.toFixed(2), locationId, note: note.trim() || null });
      setCredit(false);
      if (!r.ok) return toast(r.error.message, "error");
      setDone({ docNo: r.data.docNo, amount: r.data.total, name: head.name, creditTo: who.name, who: null });
      router.refresh();
      load();
    });
  };
  /** PAY NOW: out of the drawer by the picked method; Who stays optional (a staff member for salary-type heads). */
  const save = () => {
    if (!head || !ready()) return;
    if (staffHead && party?.kind !== "staff") { setPicking(true); return toast(t("Pick the staff member"), "error"); }
    if (!method) return toast(t("Pick how"), "error");
    start(async () => {
      const r = await counterPayment({ direction: "out", partyKind: "expense", partyId: head.id, staffMode: null, amount: amount.toFixed(2), paymentMethodId: method.id, accountId: accountFor(method), locationId, note: note.trim() || null,
        payeeKind: party?.kind ?? null, payeeId: party?.id ?? null });
      if (!r.ok) return toast(r.error.message, "error");
      setDone({ docNo: r.data.docNo, amount: r.data.total, name: head.name, creditTo: null, who: party ? { name: party.name, staff: party.kind === "staff" } : null });
      router.refresh();
      load();
    });
  };

  const again = () => { setDone(null); setHead(null); setText(""); setNote(""); setQ(""); setCredit(false); setParty(null); };

  if (done) {
    return (
      <Sheet title={title} onClose={onClose} width="w-[520px]" zIndex="z-[160]">
        <div className="py-4 text-center">
          <div className="mx-auto mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-accent text-[34px] text-white">✓</div>
          <div className="text-[22px] font-bold">{t("Spent {amount}", { amount: fmt(done.amount, sym) })}</div>
          <div className="mt-1 text-[16px] text-ink-soft">{t("on {name}", { name: done.name })} · {done.docNo}</div>
          {done.who && <div className="mt-1 text-[16px] font-semibold">{done.who.staff ? t("for {name}", { name: done.who.name }) : t("paid to {name}", { name: done.who.name })}</div>}
          {done.creditTo && <div className="mt-1 text-[16px] font-semibold">{t("On credit — on {name}'s account", { name: done.creditTo })}</div>}
          {today !== null && <div className="mt-3 text-[15px] text-ink-soft">{t("Spent today: {amount}", { amount: fmt(today, sym) })}</div>}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={again} className="h-14 rounded-2xl bg-white text-[17px] font-semibold ring-1 ring-line active:bg-zebra">{t("Add another")}</button>
          <button type="button" onClick={onClose} className="h-14 rounded-2xl bg-brand text-[17px] font-bold text-white active:scale-[.98]">{t("Done")}</button>
        </div>
      </Sheet>
    );
  }

  // picking who: Customers / Suppliers / Staff tabs sit in the header, so the list keeps its room (salary-type heads: staff only)
  const tabs: Array<[CounterPartyType, string]> = [["all", t("All")], ["customer", t("Customers")], ["supplier", t("Suppliers")], ["staff", t("Staff")]];
  const pickerTabs = head && picking && !addingPerson && !staffHead ? (
    <div role="tablist" aria-label={t("Show")} className="flex gap-0.5 rounded-xl bg-zebra p-0.5 max-sm:w-full">
      {tabs.map(([k, label]) => (
        <button key={k} type="button" role="tab" aria-selected={ptab === k} onClick={() => { if (k !== ptab) { setPtab(k); setPlist(null); } }}
          className={`h-8 rounded-[10px] px-3 text-[13.5px] font-semibold transition max-sm:flex-1 max-sm:px-1 ${ptab === k ? "bg-white text-brand-2 shadow-sm" : "text-ink-soft"}`}>
          {label}
        </button>
      ))}
    </div>
  ) : undefined;

  return (
    <Sheet title={title} onClose={onClose} width="w-[560px]" zIndex="z-[160]" headerExtra={pickerTabs}>
      {head && picking && addingPerson ? (
        <>
          <p className="mb-3 text-[15px] text-ink-soft">{t("New customer — name and phone are enough.")}</p>
          <input autoFocus value={newPerson.name} onChange={(e) => setNewPerson((v) => ({ ...v, name: e.target.value }))} placeholder={t("Name")} className="mb-2 h-14 w-full rounded-2xl border border-line px-4 text-[18px] outline-none focus:border-accent" />
          <input value={newPerson.mobile} onChange={(e) => setNewPerson((v) => ({ ...v, mobile: e.target.value }))} inputMode="tel" placeholder={t("Phone number")} className="mb-3 h-14 w-full rounded-2xl border border-line px-4 text-[18px] outline-none focus:border-accent" />
          <button type="button" disabled={pending} onClick={addPerson} className="h-14 w-full rounded-2xl bg-brand text-[18px] font-bold text-white active:scale-[.98] disabled:opacity-40">{pending ? t("Saving…") : t("Add and continue")}</button>
          <button type="button" onClick={() => setAddingPerson(false)} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("Cancel")}</button>
        </>
      ) : head && picking ? (
        <>
          <div className="mb-1 text-[14px] font-semibold text-ink-soft">{staffHead ? t("Which staff member?") : credit ? t("On whose account?") : t("Who was it paid to, or for?")}</div>
          <input
            autoFocus value={pq} onChange={(e) => setPq(e.target.value)}
            placeholder={staffHead || ptab === "staff" ? t("Search staff") : ptab === "customer" ? t("Search customers") : ptab === "supplier" ? t("Search suppliers") : t("Search customer, supplier or staff")}
            className="mb-3 h-14 w-full rounded-2xl border border-line px-4 text-[18px] outline-none focus:border-accent"
          />
          {canAddCustomer && !staffHead && (ptab === "all" || ptab === "customer") && (
            <button type="button" onClick={startAddingPerson} className="mb-2 flex h-14 w-full items-center justify-center gap-2 rounded-2xl bg-brand-soft text-[17px] font-semibold text-brand-2 active:scale-[.98]">
              + {t("New customer")}
            </button>
          )}
          <div className="grid max-h-[50vh] gap-2 overflow-auto">
            {plist === null && <div className="py-6 text-center text-[16px] text-ink-soft">{t("Loading…")}</div>}
            {plist && plist.filter((p) => !staffHead || p.kind === "staff").length === 0 && <div className="py-6 text-center text-[16px] text-ink-soft">{t("Nothing found")}</div>}
            {plist?.filter((p) => !staffHead || p.kind === "staff").map((p) => (
              <button key={`${p.kind}:${p.id}`} type="button" onClick={() => pickParty(p)} className="flex min-h-[60px] items-center justify-between rounded-2xl bg-white px-4 text-left ring-1 ring-line active:bg-brand-soft">
                <span className="min-w-0">
                  <span className="block truncate text-[17px] font-semibold">{p.name}</span>
                  {p.sub && <span className="block text-[14px] text-ink-soft">{p.kind === "contact" ? p.sub.split(" · ").map((x, i) => (i === 0 ? t(x) : x)).join(" · ") : p.sub}</span>}
                </span>
                {p.kind === "staff" && <span className="rounded-full bg-zebra px-3 py-1 text-[13px] font-semibold text-ink-soft">{t("Staff")}</span>}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => { setPicking(false); setCredit(false); }} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("Cancel")}</button>
        </>
      ) : !head && adding ? (
        <>
          <p className="mb-3 text-[15px] text-ink-soft">{t("A new kind of expense — for example Tea, Transport or Electricity.")}</p>
          <input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addHead(); }} placeholder={t("Name")} className="mb-3 h-14 w-full rounded-2xl border border-line px-4 text-[18px] outline-none focus:border-accent" />
          <button type="button" disabled={pending} onClick={addHead} className="h-14 w-full rounded-2xl bg-brand text-[18px] font-bold text-white active:scale-[.98] disabled:opacity-40">{pending ? t("Saving…") : t("Add and continue")}</button>
          <button type="button" onClick={() => setAdding(false)} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("Cancel")}</button>
        </>
      ) : !head ? (
        <>
          <div className="mb-3 flex items-center justify-between rounded-2xl bg-zebra px-4 py-3">
            <span className="text-[15px] font-semibold text-ink-soft">{t("Spent today")}</span>
            <span className="text-[20px] font-bold tabular-nums">{today === null ? "…" : fmt(today, sym)}</span>
          </div>
          <div className="mb-1 text-[14px] font-semibold text-ink-soft">{t("What was it for?")}</div>
          {(heads?.length ?? 0) > 9 && (
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Search")} className="mb-2 h-12 w-full rounded-2xl border border-line px-4 text-[17px] outline-none focus:border-accent" />
          )}
          <div className="grid max-h-[50vh] grid-cols-2 gap-2 overflow-auto sm:grid-cols-3">
            {heads === null && <div className="col-span-full py-6 text-center text-[16px] text-ink-soft">{t("Loading…")}</div>}
            {canAddHead && heads !== null && (
              <button type="button" onClick={startAdding} className="flex min-h-[64px] items-center justify-center rounded-2xl bg-brand-soft px-3 text-[17px] font-semibold text-brand-2 active:scale-[.98]">+ {t("New")}</button>
            )}
            {shown.map((h) => (
              <button key={h.id} type="button" onClick={() => pickHead(h)} className="flex min-h-[64px] items-center justify-center rounded-2xl bg-white px-3 text-center text-[17px] font-semibold ring-1 ring-line active:bg-brand-soft">
                <span className="line-clamp-2 break-words">{h.name}</span>
              </button>
            ))}
            {heads !== null && shown.length === 0 && !canAddHead && <div className="col-span-full py-6 text-center text-[16px] text-ink-soft">{t("Nothing found")}</div>}
          </div>
        </>
      ) : (
        <>
          <button type="button" onClick={() => setHead(null)} className="mb-2 flex w-full items-center justify-between rounded-2xl bg-white px-4 py-3 text-left ring-1 ring-line active:bg-zebra">
            <span className="min-w-0">
              <span className="block truncate text-[17px] font-semibold">{head.name}</span>
              <span className="block text-[14px] text-brand">{t("Change")}</span>
            </span>
            <span className="rounded-full bg-zebra px-3 py-1 text-[13px] font-semibold text-ink-soft">{t("Expense")}</span>
          </button>

          <div className="mb-2 flex items-center justify-between rounded-2xl bg-zebra px-5 py-3">
            <span className="text-[16px] font-semibold">{t("Amount")}</span>
            <span className="text-[34px] font-black tabular-nums leading-none">{fmt(amount.toFixed(2), sym)}</span>
          </div>
          <div className="mb-3 grid grid-cols-6 gap-1.5">
            {KEYS.map((k) => (
              <button key={k} type="button" onClick={() => key(k)} aria-label={k === "⌫" ? t("Delete") : k} className="h-12 rounded-xl border border-line bg-white text-[20px] font-semibold tabular-nums active:bg-brand-soft">{k}</button>
            ))}
          </div>
          <input value={note} onChange={(e) => setNote(e.target.value.slice(0, 300))} placeholder={t("Note (optional) — e.g. tea for staff")} className="mb-3 h-12 w-full rounded-2xl border border-line px-4 text-[16px] outline-none focus:border-accent" />
          {party ? (
            <div className="mb-3 flex items-center gap-2 rounded-2xl bg-white px-4 py-3 ring-1 ring-line">
              <button type="button" onClick={() => setPicking(true)} className="min-w-0 flex-1 text-left">
                <span className="block text-[13px] text-ink-soft">{party.kind === "staff" ? t("For (staff)") : t("Paid to")}</span>
                <span className="block truncate text-[17px] font-semibold">{party.name}</span>
                <span className="block text-[14px] text-brand">{t("Change")}</span>
              </button>
              {party.kind === "contact" && bal && bal.abs().gt(0.005) && (
                <span className="shrink-0 text-right">
                  <span className="block text-[13px] text-ink-soft">{bal && bal.lt(-0.005) ? (party.side === "customer" ? t("You owe") : t("Owes you")) : party.side === "customer" ? t("Owes you") : t("You owe")}</span>
                  <span className="block text-[20px] font-bold tabular-nums">{fmt(bal.abs().toFixed(2), sym)}</span>
                </span>
              )}
              {!staffHead && <button type="button" onClick={() => setParty(null)} aria-label={t("Remove {name}", { name: party.name })} className="h-10 w-10 shrink-0 rounded-xl text-[18px] text-ink-soft active:bg-zebra">✕</button>}
            </div>
          ) : (
            <button type="button" onClick={() => setPicking(true)} className={`mb-3 flex h-14 w-full items-center justify-between rounded-2xl px-4 text-left ring-1 active:bg-zebra ${staffHead ? "bg-white ring-stop" : "bg-white ring-line"}`}>
              <span className="text-[16px] font-semibold">👤 {staffHead ? t("Pick the staff member") : t("Who — paid to or for (optional)")}</span>
              <span className="text-[14px] text-brand">{t("Search")}</span>
            </button>
          )}
          {ordered.length > 0 && (
            <>
              <div className="mb-1 text-[14px] font-semibold text-ink-soft">{t("Pay with")}</div>
              <div className={`mb-3 grid gap-2 ${ordered.length === 4 ? "grid-cols-4" : "grid-cols-3"}`}>
                {ordered.map((m) => (
                  <button key={m.id} type="button" onClick={() => setMethodId(m.id)} className={`h-14 rounded-2xl text-[17px] font-bold transition active:scale-95 ${methodId === m.id ? "bg-brand text-white shadow" : "bg-white text-ink ring-1 ring-line"}`}>
                    {ICON[m.kind] ?? "💰"} {t(m.name)}
                  </button>
                ))}
              </div>
            </>
          )}
          <div className={`grid gap-2 ${ordered.length > 0 ? "grid-cols-[1.6fr_1fr]" : ""}`}>
            {ordered.length > 0 && (
              <button type="button" disabled={pending || !method} onClick={save} className="h-[68px] rounded-2xl bg-accent px-3 text-[20px] font-black text-white shadow-lg active:scale-[.98] disabled:opacity-40">
                {pending ? t("Saving…") : t("✓ PAY NOW {amount}", { amount: fmt(amount.toFixed(2), sym) })}
              </button>
            )}
            <button type="button" disabled={pending} onClick={() => saveCredit(party)} className="flex h-[68px] min-w-0 flex-col items-center justify-center rounded-2xl bg-white px-2 text-brand-2 ring-2 ring-brand/40 active:scale-[.98] disabled:opacity-40">
              <span className="text-[18px] font-black">📒 {t("ON CREDIT")}</span>
              <span className="max-w-full truncate text-[12px] font-medium text-ink-soft">{party ? t("On {name}'s account", { name: party.name }) : t("Not paid — pick whose account")}</span>
            </button>
          </div>
        </>
      )}
      <button type="button" onClick={onClose} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("← Back")}</button>
    </Sheet>
  );
}
