"use client";
import { MultiPayField, splitProblem, type SplitLine } from "@/components/payments/MultiPay";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import { counterAddExpenseHead, counterBalance, counterCreditExpense, counterCreditParties, counterExpenseHeads, counterPayment, type CounterCreditParty, type CounterPartyType, type ExpenseHead } from "@/lib/services/counter-money";
import { quickAddCustomerAction } from "@/lib/services/sales";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { useT } from "@/lib/i18n";
import { getAccountsForMethod, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { Avatar, Keypad, MethodButtons, PanelSheet, Seg } from "../PanelSheet";
import { PhoneInput } from "@/components/phone/PhoneInput";

/** The "On credit" way of paying: nothing leaves the drawer. */
const CREDIT = -1;
const isStaffHead = (name: string) => /salar|wage|staff/i.test(name);

/**
 * Simple POS › More › Add expense (docs/mockups/pos-more-and-screens.html §3): tap what it was for — the heads used most
 * first, with what was spent on them today — then the amount, an optional note and who, and how it was paid. Paid: the
 * same paid expense as the Money window (counter-money.ts → money voucher → expense document). On credit is one of the
 * ways of paying: nothing leaves the drawer and the expense goes on a customer's, supplier's or staff member's account
 * (expense-credit.ts), so it needs whose account.
 */
export function SimpleExpenseSheet({ sym, locationId, methods, accounts, canAddHead = false, canAddCustomer = false, onClose }: {
  sym: string;
  locationId: number;
  methods: PaymentMethodOption[];
  accounts: PaymentAccountOption[];
  /** "+ New head" — expense.categories.manage. */
  canAddHead?: boolean;
  /** Who › "+ New customer" (name + phone) — contact.customer.create. */
  canAddCustomer?: boolean;
  onClose: () => void;
}) {
  // one key per entry (review M2): a retry after a lost answer posts it once; a new key after each save
  const moneyKey = useRef(crypto.randomUUID());
  const t = useT();
  const router = useRouter();
  const [heads, setHeads] = useState<ExpenseHead[] | null>(null);
  const [today, setToday] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [head, setHead] = useState<ExpenseHead | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [done, setDone] = useState<{ docNo: string; amount: string; name: string; creditTo: string | null; who: { name: string; staff: boolean } | null } | null>(null);
  const [pending, start] = useTransition();
  // Who: paid to / for (optional), whose account (on credit), the staff member (salary-type heads)
  const [ptab, setPtab] = useState<CounterPartyType>("all");
  const staffHead = head ? isStaffHead(head.name) : false;
  const ptype: CounterPartyType = staffHead ? "staff" : ptab;
  const [party, setParty] = useState<CounterCreditParty | null>(null);
  const [picking, setPicking] = useState(false);
  const [pq, setPq] = useState("");
  const [plist, setPlist] = useState<{ key: string; rows: CounterCreditParty[] } | null>(null);
  const [addingPerson, setAddingPerson] = useState(false);
  const [newPerson, setNewPerson] = useState({ name: "", mobile: "" });
  const [balOf, setBalOf] = useState<{ key: string; v: string } | null>(null);
  const partyKey = party ? `${party.kind}:${party.id}` : "";
  const bal = balOf && balOf.key === partyKey ? new Decimal(balOf.v) : null;

  const visible = useMemo(() => methods.filter((m) => m.kind !== "credit" && (m.kind === "cash" || getAccountsForMethod(m, accounts).length > 0)), [methods, accounts]);
  const ordered = useMemo(() => {
    const rank = (m: PaymentMethodOption) => ({ cash: 0, upi: 1, card: 2 } as Record<string, number>)[m.kind] ?? 9;
    return [...visible].sort((a, b) => rank(a) - rank(b));
  }, [visible]);
  const [split, setSplit] = useState<SplitLine[] | null>(null); // Multi-pay
  const pickMethod = (id: number) => { setMethodId(id); setSplit(null); };
  const [methodId, setMethodId] = useState<number>(ordered[0]?.id ?? CREDIT);
  const credit = methodId === CREDIT;
  const method = visible.find((m) => m.id === methodId) ?? null;
  const accountFor = (m: PaymentMethodOption) => m.defaultAccountId ?? getAccountsForMethod(m, accounts)[0]?.id ?? null;

  const pkey = `${credit}|${ptype}|${pq}`;
  useEffect(() => {
    if (!picking) return;
    let live = true;
    const h = setTimeout(() => {
      counterCreditParties(pq, credit, ptype).then((rows) => { if (live) setPlist({ key: pkey, rows }); }).catch(() => { if (live) setPlist({ key: pkey, rows: [] }); });
    }, pq ? 200 : 0);
    return () => { live = false; clearTimeout(h); };
  }, [pq, picking, credit, ptype, pkey]);
  const prows = plist?.key === pkey ? plist.rows.filter((p) => !staffHead || p.kind === "staff") : null;

  useEffect(() => {
    if (party?.kind !== "contact") return;
    let live = true;
    const key = `${party.kind}:${party.id}`;
    counterBalance(party.id, party.side === "customer" ? "in" : "out").then((b) => { if (live && b) setBalOf({ key, v: b.balance }); }).catch(() => {});
    return () => { live = false; };
  }, [party]);

  const load = () => counterExpenseHeads(locationId).then((r) => { setHeads(r.heads); setToday(r.today); }).catch(() => setHeads([]));
  useEffect(() => { load(); }, [locationId]); // eslint-disable-line react-hooks/exhaustive-deps

  // "Used most": the ones used in the last 90 days, up to six; the rest under "All heads". A search shows one list.
  const { most, rest } = useMemo(() => {
    const term = q.trim().toLowerCase();
    const all = (heads ?? []).filter((h) => !term || h.name.toLowerCase().includes(term));
    if (term) return { most: [], rest: all };
    const most = [...all].filter((h) => h.used > 0).sort((a, b) => b.used - a.used).slice(0, 6);
    const ids = new Set(most.map((h) => h.id));
    return { most, rest: all.filter((h) => !ids.has(h.id)).sort((a, b) => a.name.localeCompare(b.name)) };
  }, [heads, q]);

  const amount = text === "" ? new Decimal(0) : new Decimal(text);
  const key = (k: string) => setText((v) => (k === "⌫" ? v.slice(0, -1) : v === "0" ? k : (v + k).replace(/^0+(?=\d)/, "")).slice(0, 10));
  const title = t("Add expense");
  const steps = [t("What for"), t("Amount")];

  const startAdding = () => { setNewName(q.trim()); setAdding(true); };
  const addHead = () => {
    const name = newName.trim();
    if (!name) return toast(t("Enter the name"), "error");
    start(async () => {
      const r = await counterAddExpenseHead({ name });
      if (!r.ok) return toast((r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(", ") : r.error.message) || t("Could not add"), "error");
      const h: ExpenseHead = { ...r.data, used: 0, today: "0" };
      setHeads((hs) => (hs?.some((x) => x.id === h.id) ? hs : [h, ...(hs ?? [])]));
      setHead(h);
      setAdding(false);
      setQ("");
    });
  };

  const pickHead = (h: ExpenseHead) => {
    setHead(h);
    if (isStaffHead(h.name) && party && party.kind !== "staff") setParty(null);
  };
  const pickParty = (p: CounterCreditParty) => { setParty(p); setPicking(false); setPq(""); };
  const startAddingPerson = () => {
    const typed = pq.trim();
    setNewPerson(/^[+\d\s-]{6,}$/.test(typed) ? { name: "", mobile: typed.replace(/[\s-]/g, "") } : { name: typed, mobile: "" });
    setAddingPerson(true);
  };
  const addPerson = () => {
    const name = newPerson.name.trim(), mobile = newPerson.mobile.trim();
    if (!name) return toast(t("Enter the name"), "error");
    if (!mobile) return toast(t("Enter a valid phone number"), "error");
    start(async () => {
      const r = await quickAddCustomerAction({ name, mobile });
      if (!r.ok) return toast((r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(", ") : r.error.message) || t("Could not add customer"), "error");
      setAddingPerson(false);
      pickParty({ kind: "contact", id: r.data.id, name, sub: mobile, side: "customer" });
    });
  };

  // on credit and salary-type heads need a person; the button then asks for one first
  const needsWho = (credit || staffHead) && (!party || (staffHead && party.kind !== "staff"));
  const save = () => {
    if (!head) return;
    if (amount.lte(0.005)) return toast(t("Enter the amount"), "error");
    if (needsWho) { setPicking(true); return; }
    if (credit) {
      const who = party!;
      start(async () => {
        const r = await counterCreditExpense({ expenseCategoryId: head.id, partyKind: who.kind, partyId: who.id, amount: amount.toFixed(2), locationId, note: note.trim() || null });
        if (!r.ok) return toast(r.error.message, "error");
        setDone({ docNo: r.data.docNo, amount: r.data.total, name: head.name, creditTo: who.name, who: null });
        router.refresh();
        load();
      });
      return;
    }
    if (!method) return toast(t("Pick how"), "error");
    const wrong = splitProblem(split, amount, sym, { t });
    if (wrong) return toast(wrong, "error");
    start(async () => {
      const r = await counterPayment({ clientKey: moneyKey.current, direction: "out", partyKind: "expense", partyId: head.id, staffMode: null, amount: amount.toFixed(2), split, paymentMethodId: method.id, accountId: accountFor(method), locationId, note: note.trim() || null,
        payeeKind: party?.kind ?? null, payeeId: party?.id ?? null });
      if (!r.ok) return toast(r.error.message, "error");
      moneyKey.current = crypto.randomUUID();
      setDone({ docNo: r.data.docNo, amount: r.data.total, name: head.name, creditTo: null, who: party ? { name: party.name, staff: party.kind === "staff" } : null });
      router.refresh();
      load();
    });
  };

  const again = () => { setSplit(null); setDone(null); setHead(null); setText(""); setNote(""); setQ(""); setParty(null); setMethodId(ordered[0]?.id ?? CREDIT); };
  const big = "h-14 w-full rounded-[12px] text-[18px] font-bold active:scale-[.99] disabled:active:scale-100";

  if (done) {
    return (
      <PanelSheet title={title} onClose={onClose} footer={
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={again} className={`${big} border-2 border-line bg-white text-brand`}>{t("Add another")}</button>
          <button type="button" onClick={onClose} className={`${big} bg-accent text-white`}>{t("Done")}</button>
        </div>
      }>
        <div className="my-auto py-6 text-center">
          <div className="mx-auto mb-3 grid h-16 w-16 place-items-center rounded-full bg-accent text-[32px] text-white">✓</div>
          <div className="text-[22px] font-bold">{t("Spent {amount}", { amount: fmt(done.amount, sym) })}</div>
          <div className="mt-1 text-[16px] text-ink-soft">{t("on {name}", { name: done.name })} · {done.docNo}</div>
          {done.who && <div className="mt-1 text-[16px] font-semibold">{done.who.staff ? t("for {name}", { name: done.who.name }) : t("paid to {name}", { name: done.who.name })}</div>}
          {done.creditTo && <div className="mt-1 text-[16px] font-semibold">{t("On credit — on {name}'s account", { name: done.creditTo })}</div>}
          {today !== null && <div className="mt-3 text-[15px] text-ink-soft">{t("Spent today: {amount}", { amount: fmt(today, sym) })}</div>}
        </div>
      </PanelSheet>
    );
  }

  if (head && picking && addingPerson) {
    return (
      <PanelSheet title={t("New customer")} onClose={onClose} onBack={() => setAddingPerson(false)}
        footer={<button type="button" disabled={pending} onClick={addPerson} className={`${big} bg-accent text-white disabled:opacity-40`}>{pending ? t("Saving…") : t("Add and continue")}</button>}>
        <p className="text-[15px] text-ink-soft">{t("New customer — name and phone are enough.")}</p>
        <input autoFocus value={newPerson.name} onChange={(e) => setNewPerson((v) => ({ ...v, name: e.target.value }))} placeholder={t("Name")} className="h-14 w-full rounded-[12px] border border-line px-4 text-[18px] outline-none focus:border-accent" />
        <PhoneInput defaultValue={newPerson.mobile} onPhoneChange={(m) => setNewPerson((v) => ({ ...v, mobile: m }))} placeholder={t("Phone number")} className="!h-14 !rounded-r-[12px] !text-[18px]" />
      </PanelSheet>
    );
  }

  if (head && picking) {
    const tabs: Array<{ v: CounterPartyType; label: string }> = [{ v: "all", label: t("All") }, { v: "customer", label: t("Customers") }, { v: "supplier", label: t("Suppliers") }, { v: "staff", label: t("Staff") }];
    return (
      <PanelSheet title={staffHead ? t("Which staff member?") : credit ? t("On whose account?") : t("Who was it paid to, or for?")} onClose={onClose} onBack={() => setPicking(false)}>
        {!staffHead && <div className="overflow-x-auto"><Seg value={ptab} options={tabs} onChange={setPtab} /></div>}
        <input
          autoFocus value={pq} onChange={(e) => setPq(e.target.value)} type="search"
          placeholder={ptype === "staff" ? t("Search staff") : ptype === "customer" ? t("Search customers") : ptype === "supplier" ? t("Search suppliers") : t("Search customer, supplier or staff")}
          className="h-11 w-full rounded-[10px] border border-line px-3 text-[16px] outline-none focus:border-accent"
        />
        {canAddCustomer && !staffHead && (ptab === "all" || ptab === "customer") && (
          <button type="button" onClick={startAddingPerson} className="self-start text-[15px] font-semibold text-accent">+ {t("New customer")}</button>
        )}
        <div className="overflow-hidden rounded-[14px] border border-line">
          {prows === null && <div className="py-8 text-center text-[16px] text-ink-soft">{t("Loading…")}</div>}
          {prows?.length === 0 && <div className="py-8 text-center text-[16px] text-ink-soft">{t("Nothing found")}</div>}
          {prows?.map((p) => (
            <button key={`${p.kind}:${p.id}`} type="button" onClick={() => pickParty(p)} className="flex min-h-[60px] w-full items-center gap-3 border-b border-line-soft bg-white px-3.5 text-left last:border-b-0 active:bg-brand-soft">
              <Avatar name={p.name} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[16.5px] font-semibold">{p.name}</span>
                {p.sub && <span className="block truncate text-[13.5px] text-ink-soft">{p.kind === "contact" ? p.sub.split(" · ").map((x, i) => (i === 0 ? t(x) : x)).join(" · ") : p.sub}</span>}
              </span>
              {p.kind === "staff" && <span className="shrink-0 rounded-full bg-zebra px-3 py-1 text-[13px] font-semibold text-ink-soft">{t("Staff")}</span>}
            </button>
          ))}
        </div>
      </PanelSheet>
    );
  }

  if (!head && adding) {
    return (
      <PanelSheet title={t("New head")} onClose={onClose} onBack={() => setAdding(false)}
        footer={<button type="button" disabled={pending} onClick={addHead} className={`${big} bg-accent text-white disabled:opacity-40`}>{pending ? t("Saving…") : t("Add and continue")}</button>}>
        <p className="text-[15px] text-ink-soft">{t("A new kind of expense — for example Tea, Transport or Electricity.")}</p>
        <input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addHead(); }} placeholder={t("Name")} className="h-14 w-full rounded-[12px] border border-line px-4 text-[18px] outline-none focus:border-accent" />
      </PanelSheet>
    );
  }

  if (!head) {
    const tile = (h: ExpenseHead) => (
      <button key={h.id} type="button" onClick={() => pickHead(h)} className="flex min-h-[60px] flex-col items-center justify-center rounded-[10px] border border-line bg-white px-2 py-1.5 text-center active:bg-brand-soft">
        <span className="line-clamp-2 break-words text-[15.5px] font-semibold leading-tight">{h.name}</span>
        {Number(h.today) > 0.005 && <span className="mt-0.5 text-[12.5px] font-medium text-ink-soft">{t("{amount} today", { amount: fmt(h.today, sym) })}</span>}
      </button>
    );
    const grid = "grid grid-cols-3 gap-2 max-sm:grid-cols-2";
    return (
      <PanelSheet title={title} steps={steps} step={0} onClose={onClose}>
        <div className="flex items-center justify-between rounded-[12px] bg-zebra px-4 py-2.5">
          <span className="text-[15px] font-semibold text-ink-soft">{t("Spent today")}</span>
          <span className="text-[19px] font-bold tabular-nums">{today === null ? "…" : fmt(today, sym)}</span>
        </div>
        {(heads?.length ?? 0) > 9 && (
          <input value={q} onChange={(e) => setQ(e.target.value)} type="search" placeholder={t("Find a head")} className="h-11 w-full rounded-[10px] border border-line px-3 text-[16px] outline-none focus:border-accent" />
        )}
        {heads === null && <div className="py-8 text-center text-[16px] text-ink-soft">{t("Loading…")}</div>}
        {most.length > 0 && (
          <>
            <div className="-mb-1 text-[13px] font-semibold uppercase tracking-wide text-ink-soft">{t("Used most")}</div>
            <div className={grid}>{most.map(tile)}</div>
          </>
        )}
        {heads !== null && (rest.length > 0 || canAddHead) && (
          <>
            {most.length > 0 && <div className="-mb-1 text-[13px] font-semibold uppercase tracking-wide text-ink-soft">{t("All heads")}</div>}
            <div className={grid}>
              {rest.map(tile)}
              {canAddHead && (
                <button type="button" onClick={startAdding} className="flex min-h-[60px] items-center justify-center rounded-[10px] border border-dashed border-brand/50 bg-white px-2 text-[15.5px] font-semibold text-accent active:bg-brand-soft">+ {t("New head")}</button>
              )}
            </div>
          </>
        )}
        {heads !== null && most.length === 0 && rest.length === 0 && !canAddHead && <div className="py-8 text-center text-[16px] text-ink-soft">{t("Nothing found")}</div>}
      </PanelSheet>
    );
  }

  return (
    <PanelSheet title={title} steps={steps} step={1} onClose={onClose} onBack={() => setHead(null)} footer={
      <button type="button" disabled={pending || amount.lte(0.005)} onClick={save} className={`${big} bg-accent text-white disabled:bg-[#c9d6ec]`}>
        {pending ? t("Saving…")
          : amount.lte(0.005) ? t("Enter the amount")
          : needsWho ? (staffHead ? t("Pick the staff member") : t("Pick whose account"))
          : credit ? t("Put {amount} on {name}'s account", { amount: fmt(amount.toFixed(2), sym), name: party!.name })
          : t("Pay {amount}", { amount: fmt(amount.toFixed(2), sym) })}
      </button>
    }>
      <div className="flex items-center justify-between gap-3 rounded-[14px] border border-line px-4 py-2.5">
        <span className="min-w-0">
          <span className="block truncate text-[16.5px] font-semibold">{head.name}</span>
          {Number(head.today) > 0.005 && <span className="block text-[13.5px] text-ink-soft">{t("{amount} today", { amount: fmt(head.today, sym) })}</span>}
        </span>
        {party ? (
          <span className="flex min-w-0 shrink items-center gap-1">
            <button type="button" onClick={() => setPicking(true)} className="min-w-0 text-right">
              <span className="block text-[12.5px] text-ink-soft">{credit ? t("On the account of") : party.kind === "staff" ? t("For (staff)") : t("Paid to")}</span>
              <span className="block truncate text-[15px] font-semibold text-accent">{party.name}{party.kind === "contact" && bal && bal.abs().gt(0.005) ? ` · ${fmt(bal.abs().toFixed(2), sym)}` : ""}</span>
            </button>
            {!staffHead && <button type="button" onClick={() => setParty(null)} aria-label={t("Remove {name}", { name: party.name })} className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-ink-soft active:bg-zebra">✕</button>}
          </span>
        ) : (
          <button type="button" onClick={() => setPicking(true)} className={`shrink-0 text-[15px] font-semibold ${staffHead || credit ? "text-stop" : "text-accent"}`}>
            {staffHead ? t("Pick the staff member") : credit ? t("Pick whose account") : t("+ Who (optional)")}
          </button>
        )}
      </div>
      <div className="flex items-center justify-between rounded-[12px] bg-zebra px-4 py-3">
        <span className="text-[16px] font-semibold text-ink-soft">{t("Amount")}</span>
        <span className="text-[32px] font-bold tabular-nums leading-none">{fmt(amount.toFixed(2), sym)}</span>
      </div>
      <Keypad onKey={key} />
      <input value={note} onChange={(e) => setNote(e.target.value.slice(0, 300))} placeholder={t("Note (optional) — e.g. tea for staff")} className="h-11 w-full rounded-[10px] border border-line px-3 text-[16px] outline-none focus:border-accent" />
      <div>
        <div className="mb-1.5 text-[14px] font-semibold text-ink-soft">{t("How")}</div>
        <MethodButtons methods={ordered} value={split ? null : methodId} onChange={pickMethod} extra={
          <button type="button" onClick={() => pickMethod(CREDIT)} aria-pressed={credit}
            className={`h-12 truncate rounded-[10px] px-2 text-[16px] font-semibold ${credit ? "border-2 border-brand bg-brand-soft text-brand" : "border border-line bg-white text-ink"}`}>
            {t("On credit")}
          </button>
        } />
        {!credit && <div className="mt-2"><MultiPayField simple split={split} total={amount.toFixed(2)} sym={sym} methods={ordered} accounts={accounts} paying
          onSplit={(l, sum) => { setSplit(l); if (l && amount.lte(0)) setText(sum.replace(/\.00$/, "")); }} /></div>}
        {credit && <p className="mt-1.5 px-1 text-[13px] text-ink-soft">{t("Nothing leaves the drawer — it goes on the person's account")}</p>}
      </div>
    </PanelSheet>
  );
}
