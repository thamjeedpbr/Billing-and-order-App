"use client";
import { MultiPayField, splitProblem, type SplitLine } from "@/components/payments/MultiPay";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import { counterAddExpenseHead, counterBalance, counterCreditParties, counterPayment, counterTransfer, duesParties, moneyToday, openBillsOf, payFinder,
  type CounterCreditParty, type DuesParty, type MoneyToday, type OpenBill, type PayFinder, type PayScope } from "@/lib/services/counter-money";
import { payExpense, payExpenseSplit } from "@/lib/services/expenses";
import { quickAddCustomerAction } from "@/lib/services/sales";
import { Alert, Button, Card, Choice, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { PhoneBar } from "@/components/ui/PhoneBar";
import { Icon } from "@/components/shell/icons";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { fmtDate, fmtTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { getAccountsForMethod, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { initials } from "@/components/sales/CustomerPicker";
import { PhoneInput } from "@/components/phone/PhoneInput";

/** What the money is for (Make payment): the tiles. */
type Purpose = "supplier" | "expense" | "staff" | "refund" | "move";
type StaffMode = "salary" | "wage" | "advance";
/**
 * Who is being paid: a contact's dues (a supplier on Pay, a customer on Receive), a staff member, a customer's advance
 * given back (`refund`), or an expense saved as not paid (`unpaid`, `due` is what is left on it).
 */
type Picked = { kind: "contact" | "staff" | "refund" | "unpaid"; id: number; name: string; sub: string | null; due?: string; docNo?: string | null };
type Head = { id: number; name: string };
const D = (v: string | number | null | undefined) => { try { const d = new Decimal(v === "" || v == null ? 0 : v); return d.isFinite() ? d : new Decimal(0); } catch { return new Decimal(0); } };
const OFFLINE = "Could not reach the server. Check the connection and try again.";
const GRID: Record<number, string> = { 1: "sm:grid-cols-1", 2: "sm:grid-cols-2", 3: "sm:grid-cols-3", 4: "sm:grid-cols-4", 5: "sm:grid-cols-5" };

/**
 * Receive payment / Make payment for the office (docs/mockups/simple-everyday.html, mock-ups 2 and 3): pick who, see
 * what is owed, confirm the amount and how it was paid, one button. It posts the same one-row voucher as the Simple
 * POS sheet (counter-money.ts), dated today. Many entries at once, another date, or money against a ledger stay on the
 * Money window ("Many payments at once").
 *
 * Make payment keeps everything on one screen (docs/mockups/make-payment-one-screen.html): one search over suppliers,
 * staff, unpaid expenses, customers with an advance and expense heads; the tiles under it narrow that search, and what
 * is picked opens below them — a new expense and a customer's advance given back included.
 */
export function SimpleMoney({ direction, sym, locationId, locationName, methods, accounts, can, today, initialContact = null, win }: {
  direction: "in" | "out"; sym: string; locationId: number; locationName: string | null;
  methods: PaymentMethodOption[]; accounts: PaymentAccountOption[];
  can: { contacts: boolean; addCustomer: boolean; expense: boolean; transfer: boolean; refund?: boolean; payExpense?: boolean; addHead?: boolean };
  /** The business's today (YYYY-MM-DD): the date an unpaid expense is paid on. */
  today?: string;
  /** Opened for one person (?contact=): that person is already picked. */
  initialContact?: { id: number; name: string; mobile: string | null } | null;
  /** Drawn inside a quick window (shell/QuickWindows.tsx): no page header; Done closes the window; it is told when something unsaved is on screen. */
  win?: { onDone: () => void; onState: (s: { dirty: boolean; subtitle?: string }) => void };
}) {
  const tz = useTimeZone();
  const router = useRouter();
  const receive = direction === "in";
  const title = receive ? "Receive payment" : "Make payment";
  const many = `/money?tab=${receive ? "receive" : "pay"}`;
  const [pending, start] = useTransition();

  // ---- what is being paid for (Make payment only); null = everything ----
  const [purpose, setPurpose] = useState<Purpose | null>(initialContact ? "supplier" : null);
  // ---- who ----
  const [party, setParty] = useState<Picked | null>(initialContact ? { kind: "contact", id: initialContact.id, name: initialContact.name, sub: initialContact.mobile } : null);
  const [head, setHead] = useState<Head | null>(null);
  // one key per entry (review M2): a retry after a lost answer posts it once; a new key after each save
  const moneyKey = useRef(crypto.randomUUID());
  const [q, setQ] = useState("");
  const [people, setPeople] = useState<DuesParty[] | null>(null);
  const [found, setFound] = useState<PayFinder | null>(null);
  /** The search `found` answers: until the next answer arrives the old rows stay, dimmed, under their own headings. */
  const [foundFor, setFoundFor] = useState<{ q: string; scope: PayScope } | null>(null);
  const scope: PayScope = purpose && purpose !== "move" ? purpose : "all";
  // the result row the arrow keys are on; back to none whenever new results arrive
  const [hi, setHi] = useState(-1);
  // bumped after every save: the lists and today's figures load again (the person just paid moves down the list)
  const [tick, setTick] = useState(0);
  // Receive: customers who owe you, or everyone (an advance can be taken from anyone)
  const [who, setWho] = useState<"owe" | "all">("owe");
  // the desktop side panel: today's money and the total still waiting
  const [day, setDay] = useState<MoneyToday | null>(null);
  useEffect(() => {
    let live = true;
    moneyToday(direction, locationId).then((r) => { if (live) setDay(r); }).catch(() => {});
    return () => { live = false; };
  }, [direction, locationId, tick]);
  // Receive: the customer list; Make payment: the finder (not while moving money or once someone is picked)
  useEffect(() => {
    if (!receive && purpose === "move") return;
    let live = true;
    const h = setTimeout(() => {
      if (receive) duesParties(q, direction).then((r) => { if (live) setPeople(r); }).catch(() => { if (live) setPeople([]); });
      else payFinder(q, scope).then((r) => { if (live) { setFound(r); setFoundFor({ q, scope }); setHi(-1); } }).catch(() => { if (live) { setFound({ suppliers: [], staff: [], unpaid: [], advances: [], heads: [] }); setFoundFor({ q, scope }); } });
    }, q ? 200 : 0);
    return () => { live = false; clearTimeout(h); };
  }, [q, direction, receive, purpose, scope, tick]);

  // what the picked person owes (or is owed) and their unpaid bills; for a customer's refund, the advance held
  const [owedOf, setOwedOf] = useState<{ key: string; balance: string; bills: OpenBill[]; more: number } | null>(null);
  const balanceKey = party && (party.kind === "contact" || party.kind === "refund") ? `${party.kind}:${party.id}` : null;
  useEffect(() => {
    if (!party || !balanceKey) return;
    let live = true;
    const refund = party.kind === "refund";
    Promise.all([counterBalance(party.id, direction, refund), refund ? Promise.resolve({ bills: [], more: 0 }) : openBillsOf(party.id, direction)])
      .then(([b, o]) => { if (live && b) setOwedOf({ key: balanceKey, balance: b.balance, bills: o.bills, more: o.more }); })
      .catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [balanceKey, direction]);
  const info = party?.kind === "unpaid" ? { balance: party.due ?? "0", bills: [] as OpenBill[], more: 0 } : owedOf && owedOf.key === balanceKey ? owedOf : null;
  const owed = info ? D(info.balance) : null;

  // ---- how much ----
  const [text, setText] = useState("");
  const [touched, setTouched] = useState(false);
  // the amount starts at everything owed; typing replaces it
  const amountText = touched || !owed || owed.lte(0.005) ? text : owed.toFixed(2);
  const amount = D(amountText);
  const [staffMode, setStaffMode] = useState<StaffMode>("salary");
  const setAmount = (v: string) => { setTouched(true); setText(v.replace(/[^0-9.]/g, "")); };

  // ---- how ----
  const visible = useMemo(() => methods.filter((m) => m.kind !== "credit" && (m.kind === "cash" || getAccountsForMethod(m, accounts).length > 0) && (receive || purpose !== "supplier" || m.allowedInPurchase !== false)), [methods, accounts, receive, purpose]);
  const [methodId, setMethodId] = useState<number | null>(null);
  const method = visible.find((m) => m.id === methodId) ?? visible[0] ?? null;
  const methodAccounts = method ? getAccountsForMethod(method, accounts) : [];
  const [accountId, setAccountId] = useState("");
  const account = accountId && methodAccounts.some((a) => String(a.id) === accountId) ? Number(accountId) : method?.defaultAccountId ?? methodAccounts[0]?.id ?? null;
  const [split, setSplit] = useState<SplitLine[] | null>(null); // Multi-pay
  const [note, setNote] = useState("");
  const [referenceNo, setReferenceNo] = useState("");
  const [more, setMore] = useState(false);

  // ---- a new expense: who it was paid to (optional) ----
  const [payee, setPayee] = useState<CounterCreditParty | null>(null);
  const [payeeQ, setPayeeQ] = useState("");
  const [payees, setPayees] = useState<CounterCreditParty[]>([]);
  useEffect(() => {
    if (!payeeQ.trim()) return;
    let live = true;
    const h = setTimeout(() => counterCreditParties(payeeQ, false).then((r) => { if (live) setPayees(r.slice(0, 6)); }).catch(() => {}), 200);
    return () => { live = false; clearTimeout(h); };
  }, [payeeQ]);
  const [allHeads, setAllHeads] = useState(false);
  const [newHead, setNewHead] = useState<string | null>(null);
  const addHead = () => {
    const name = (newHead ?? "").trim();
    if (!name) return toast("Type the name", "error");
    start(async () => {
      try {
        const r = await counterAddExpenseHead({ name });
        if (!r.ok) return toast(r.error.message || "Could not add it", "error");
        setHead(r.data); setNewHead(null); setFound((f) => (f && !f.heads.some((h) => h.id === r.data.id) ? { ...f, heads: [r.data, ...f.heads] } : f));
      } catch { toast(OFFLINE, "error"); }
    });
  };

  // ---- move money ----
  const [fromId, setFromId] = useState("");
  const [toId, setToId] = useState("");

  // ---- add a customer on the spot (Receive) ----
  const [adding, setAdding] = useState<null | { name: string; mobile: string }>(null);
  const addCustomer = () => {
    if (!adding) return;
    const name = adding.name.trim(), mobile = adding.mobile.trim();
    if (!name) return toast("Type the customer's name", "error");
    if (!mobile) return toast("Type the mobile number", "error");
    start(async () => {
      try {
        const r = await quickAddCustomerAction({ name, mobile });
        if (!r.ok) return toast((r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(", ") : r.error.message) || "Could not add the customer", "error");
        setParty({ kind: "contact", id: r.data.id, name, sub: mobile }); setAdding(null);
      } catch { toast(OFFLINE, "error"); }
    });
  };

  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ docNo: string; amount: string; line: string; contactId: number | null } | null>(null);
  const clearMoney = () => { setSplit(null); setText(""); setTouched(false); setNote(""); setReferenceNo(""); setError(null); setStaffMode("salary"); setPayee(null); setPayeeQ(""); setMore(false); };
  /** Back to the start of the chosen tile (the tiles stay, so the next payment is one tap). */
  const reset = () => { setDone(null); setParty(null); setHead(null); setQ(""); setFromId(""); setToId(""); setNewHead(null); clearMoney(); };
  const choose = (p: Purpose) => { setDone(null); setPurpose(purpose === p ? null : p); setParty(null); setHead(null); setQ(""); setNewHead(null); setAllHeads(false); clearMoney(); };
  const pick = (p: Picked) => { setDone(null); setParty(p); setHead(null); clearMoney(); };
  const pickHead = (h: Head) => { setDone(null); setPurpose("expense"); setParty(null); setHead(h); setQ(""); clearMoney(); };

  // the quick window's dock line and its "close without saving?" question
  const dirty = !done && (!!party && party.id !== initialContact?.id || !!head || !!adding || newHead !== null || touched && !!text || purpose === "move" && (!!fromId || !!toId || !!text) || !!note || !!referenceNo);
  const winState = win?.onState;
  const subtitle = done ? undefined : [party?.name ?? head?.name ?? (purpose === "move" ? "Move money" : null), amount.gt(0.005) ? fmt(amount, sym) : null].filter(Boolean).join(", ") || undefined;
  useEffect(() => { winState?.({ dirty, subtitle }); }, [winState, dirty, subtitle]);

  const save = () => {
    setError(null);
    if (amount.lte(0.005)) return setError("Type the amount.");
    start(async () => {
      try {
        if (purpose === "move") {
          const r = await counterTransfer({ clientKey: moneyKey.current, fromAccountId: fromId, toAccountId: toId, amount: amount.toFixed(2), locationId, note: note || null });
          if (!r.ok) return setError(r.error.message);
          moneyKey.current = crypto.randomUUID();
          const name = (id: string) => accounts.find((a) => String(a.id) === id)?.name ?? "account";
          setDone({ docNo: r.data.docNo, amount: r.data.total, line: `Moved from ${name(fromId)} to ${name(toId)}`, contactId: null });
        } else if (!party && head) {
          if (!method) return setError("Pick how it was paid.");
          const r = await counterPayment({ clientKey: moneyKey.current, direction: "out", partyKind: "expense", partyId: head.id, amount: amount.toFixed(2), split, paymentMethodId: method.id, accountId: account, locationId, note: note || null, referenceNo: referenceNo || null,
            payeeKind: payee?.kind ?? null, payeeId: payee?.id ?? null });
          if (!r.ok) return setError(r.error.message);
          moneyKey.current = crypto.randomUUID();
          setDone({ docNo: r.data.docNo, amount: r.data.total, line: `Paid for ${head.name}${payee ? `, to ${payee.name}` : ""}`, contactId: null });
        } else if (party?.kind === "unpaid") {
          if (!method) return setError("Pick how it was paid.");
          if (owed && amount.gt(owed.plus(0.005))) return setError(`Only ${fmt(owed, sym)} is left to pay on this expense.`);
          const r = split ? await payExpenseSplit({ id: party.id, lines: split, paidAt: today ?? "" }) : await payExpense({ id: party.id, amount: amount.toFixed(2), paymentMethodId: method.id, accountId: account, referenceNo: referenceNo || null, paidAt: today ?? "" });
          if (!r.ok) return setError(r.error.message);
          setDone({ docNo: party.docNo ?? `#${party.id}`, amount: amount.toFixed(2), line: `Paid ${party.name}`, contactId: null });
        } else {
          if (!party) return setError(receive ? "Pick who paid." : "Pick who you are paying.");
          if (!method) return setError("Pick how it was paid.");
          if (party.kind === "refund" && owed && amount.gt(owed.plus(0.005))) return setError(owed.gt(0.005) ? `Only ${fmt(owed, sym)} is held for them. You can't give back more.` : "No advance is held for them.");
          const r = await counterPayment({ clientKey: moneyKey.current, direction, partyKind: party.kind === "staff" ? "staff" : "contact", partyId: party.id, staffMode: party.kind === "staff" ? staffMode : null, amount: amount.toFixed(2), split, paymentMethodId: method.id, accountId: account, locationId, note: note || null, referenceNo: referenceNo || null });
          if (!r.ok) return setError(r.error.message);
          moneyKey.current = crypto.randomUUID();
          setDone({ docNo: r.data.docNo, amount: r.data.total, line: receive ? `Received from ${party.name}` : party.kind === "refund" ? `Given back to ${party.name}` : `Paid to ${party.name}`, contactId: party.kind === "staff" ? null : party.id });
        }
        setTick((n) => n + 1);
        router.refresh();
      } catch { setError(OFFLINE); }
    });
  };

  // more than is held for a customer, or more than is left on an unpaid expense: said before saving, and Save is off
  const tooMuch = !!owed && (party?.kind === "refund" || party?.kind === "unpaid") && amount.gt(Decimal.max(owed, 0).plus(0.005))
    ? party?.kind === "refund" ? (owed.gt(0.005) ? `Only ${fmt(owed, sym)} is held for them. You can't give back more.` : "No advance is held for them.") : `Only ${fmt(owed, sym)} is left to pay on this expense.`
    : null;
  // ---- what the money does, in plain words ----
  const after = owed ? owed.minus(amount) : null;
  const effect = (() => {
    if (!info || !owed || amount.lte(0.005)) return null;
    if (party?.kind === "refund") {
      if (amount.gt(owed.plus(0.005))) return null;
      return `Their advance becomes ${fmt(Decimal.max(owed.minus(amount), 0), sym)}.`;
    }
    if (party?.kind === "unpaid") return amount.gte(owed.minus(0.005)) ? "Marks this expense paid." : "Part of it is paid; the rest stays not paid.";
    if (owed.lte(0.005)) return receive ? "They owe nothing, so this is kept as their advance." : "You owe them nothing, so this is kept as an advance with them.";
    if (amount.gte(owed.minus(0.005))) {
      const extra = amount.minus(owed);
      return extra.gt(0.005) ? `Clears everything. ${fmt(extra, sym)} extra is kept as ${receive ? "their advance" : "an advance with them"}.` : receive ? "Clears everything they owe." : "Clears everything you owe them.";
    }
    // the bills are cleared oldest first; say which, when the list on screen is the whole story
    const billsTotal = info.bills.reduce((a, b) => a.plus(D(b.due)), new Decimal(0));
    if (info.more > 0 || !billsTotal.minus(owed).abs().lte(0.01)) return receive ? "Goes against their oldest bills first." : "Goes against the oldest purchases first.";
    let left = amount; const cleared: string[] = []; let partBill: string | null = null, partAmount = new Decimal(0);
    for (const b of info.bills) {
      if (left.lte(0.005)) break;
      const due = D(b.due);
      if (left.gte(due.minus(0.005))) { cleared.push(b.docNo ?? `#${b.id}`); left = left.minus(due); } else { partBill = b.docNo ?? `#${b.id}`; partAmount = left; left = new Decimal(0); }
    }
    const a = cleared.length ? `Clears ${cleared.join(", ")}` : "";
    const p = partBill ? `${a ? " and takes" : "Takes"} ${fmt(partAmount, sym)} off ${partBill}` : "";
    return `${a}${p}.`;
  })();

  const quick = owed && owed.gt(0.005) ? [500, 1000, 2000, 5000, 10000].filter((n) => owed.gt(n)).slice(-3) : [];
  // a plain function, not a component: a component declared here would be a new one on every render and remount the form
  const frame = (children: React.ReactNode) => win ? <div className="w-full">{children}</div> : (
    <div className={`mx-auto w-full ${receive ? "max-w-[520px]" : "max-w-[600px]"} lg:max-w-[1180px]`}>
      <div className="-mx-3 -mt-3 mb-3 sm:hidden"><PhoneBar back="/dashboard" title={title} right={<Link href={many} className="rounded-lg bg-white/15 px-2.5 py-2 text-[13.5px] font-semibold text-white">Many at once</Link>} /></div>
      <div className="mb-3 flex items-center gap-2 max-sm:hidden">
        <Link href="/dashboard" data-hotkey="cancel" className="-ml-1 rounded-md p-1 text-ink-soft hover:bg-sel hover:text-ink" title="Back (Esc)" aria-label="Back"><Icon name="back" className="h-[18px] w-[18px]" /></Link>
        <h1 className="text-[22px] font-semibold tracking-tight">{title}</h1>
        <span className="flex-1" />
        <Link href={many} className="text-[13.5px] font-semibold text-accent hover:underline">Many payments at once</Link>
      </div>
      {children}
    </div>
  );
  const ask = "mb-2 block text-[15px] font-semibold text-ink";
  const row = "flex w-full items-center gap-2.5 border-b border-line-soft px-2.5 py-2 text-left last:border-b-0 hover:bg-zebra";
  const avatar = (text: string, square = false) => <span className={`flex h-8 w-8 shrink-0 items-center justify-center bg-brand-soft text-[12px] font-semibold text-brand ${square ? "rounded-md" : "rounded-full"}`}>{text}</span>;
  const nameCell = (name: string, sub: string | null) => <span className="min-w-0 flex-1 leading-tight"><span className="block truncate text-[14.5px] font-medium">{name}</span>{sub && <span className="block truncate text-[12.5px] text-ink-soft">{sub}</span>}</span>;

  const doneCard = done && (
        <Card className="text-center">
          <div className="mx-auto mb-3 mt-2 flex h-12 w-12 items-center justify-center rounded-full bg-brand-soft text-accent"><Icon name="check" className="h-6 w-6" /></div>
          <div className="text-[26px] font-semibold tabular-nums tracking-tight">{fmt(done.amount, sym)}</div>
          <div className="mt-0.5 text-[15px]">{done.line}</div>
          <div className="mt-0.5 text-[13px] text-ink-soft">Saved as {done.docNo}</div>
          <div className="mt-4 grid grid-cols-2 gap-2">
            <Button type="button" variant="secondary" onClick={reset} autoFocus>{receive ? "Receive another" : purpose === "expense" ? "Add another expense" : "Make another"}</Button>
            {done.contactId ? <LinkButton href={`/contacts/${done.contactId}`} variant="primary">Open their account</LinkButton> : win ? <Button type="button" variant="primary" onClick={win.onDone}>Done</Button> : <LinkButton href="/dashboard" variant="primary">Done</LinkButton>}
          </div>
        </Card>
  );

  // ---- Make payment: the search results, as groups of rows; the arrow keys walk them all ----
  type Hit = { key: string; pick: () => void; node: React.ReactNode };
  const owesCell = (balance: string, days: number | null) => {
    const b = Number(balance);
    return (
      <span className="shrink-0 text-right leading-tight">
        {b > 0.005 ? <><span className="block text-[14px] font-semibold tabular-nums text-accent">you owe {fmt(b, sym)}</span>{days != null && days > 0 && <span className="block text-[12px] text-ink-soft">for {days} {days === 1 ? "day" : "days"}</span>}</>
          : b < -0.005 ? <span className="text-[13px] text-ink-soft">advance {fmt(-b, sym)}</span>
          : <span className="text-[13px] text-ink-soft">nothing owed</span>}
      </span>
    );
  };
  const groups: Array<{ title: string | null; hits: Hit[] }> = [];
  // results for another tile are not shown at all; for an older search they are, dimmed
  const view = found && foundFor?.scope === scope ? found : null;
  const fq = foundFor?.q ?? q;
  const stale = !!view && fq !== q;
  if (!receive && view) {
    const g = (title: string | null, hits: Hit[]) => { if (hits.length) groups.push({ title, hits }); };
    const titled = scope === "all";
    const suppliers: Hit[] = view.suppliers.map((p) => ({ key: `s${p.id}`, pick: () => { setPurpose("supplier"); pick({ kind: "contact", id: p.id, name: p.name, sub: p.mobile }); },
      node: <>{avatar(initials(p.name))}{nameCell(p.name, ["Supplier", p.mobile].filter(Boolean).join(" · "))}{owesCell(p.balance, p.days)}</> }));
    const unpaid: Hit[] = view.unpaid.map((e) => {
      const name = [e.head ?? "Expense", e.note].filter(Boolean).join(", ");
      return { key: `u${e.id}`, pick: () => { setPurpose("expense"); pick({ kind: "unpaid", id: e.id, name, sub: [e.docNo, e.to ? `to ${e.to}` : null, fmtDate(e.date, tz)].filter(Boolean).join(" · "), due: e.due, docNo: e.docNo }); },
        node: <>{avatar(sym, true)}{nameCell(name, [titled ? "Unpaid expense" : null, e.docNo, e.to ? `to ${e.to}` : null].filter(Boolean).join(" · "))}<span className="shrink-0 text-right leading-tight"><span className="block text-[14px] font-semibold tabular-nums text-stop">{fmt(e.due, sym)} not paid</span><span className="block text-[12px] text-ink-soft">{fmtDate(e.date, tz)}</span></span></> };
    });
    if (scope === "all" && !fq.trim()) g(null, [...suppliers, ...unpaid]);
    else {
      g(titled ? "Suppliers" : null, suppliers);
      g(titled ? "Staff" : null, view.staff.map((p) => ({ key: `t${p.id}`, pick: () => { setPurpose("staff"); pick({ kind: "staff", id: p.id, name: p.name, sub: p.sub }); },
        node: <>{avatar(initials(p.name))}{nameCell(p.name, titled ? "Staff · salary, wage or advance" : p.sub)}</> })));
      if (scope !== "expense") g(titled ? "Unpaid expenses" : null, unpaid);
      g(titled ? "Customers with an advance" : null, view.advances.map((c) => ({ key: `c${c.id}`, pick: () => { setPurpose("refund"); pick({ kind: "refund", id: c.id, name: c.name, sub: c.mobile }); },
        node: <>{avatar(initials(c.name))}{nameCell(c.name, [titled ? "Customer" : null, c.mobile].filter(Boolean).join(" · ") || null)}<span className="shrink-0 text-right leading-tight"><span className="block text-[14px] font-semibold tabular-nums text-accent">advance {fmt(c.held, sym)}</span><span className="block text-[12px] text-ink-soft">can be given back</span></span></> })));
      if (titled) g("New expense", view.heads.map((h) => ({ key: `h${h.id}`, pick: () => pickHead(h), node: <>{avatar("+", true)}{nameCell(h.name, `Record a new ${h.name} expense`)}</> })));
    }
  }
  const flat = groups.flatMap((g) => g.hits);
  const selKey = party ? `${{ contact: "s", staff: "t", unpaid: "u", refund: "c" }[party.kind]}${party.id}` : null;
  const owing = (people ?? []).filter((p) => Number(p.balance) > 0.005);
  const shownPeople = q.trim() || who === "all" ? people ?? [] : owing;
  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" && flat.length) { e.preventDefault(); setHi((i) => Math.min(flat.length - 1, i + 1)); }
    else if (e.key === "ArrowUp" && flat.length) { e.preventDefault(); setHi((i) => Math.max(0, i - 1)); }
    else if (e.key === "Enter" && flat.length) { e.preventDefault(); flat[Math.max(0, hi)]!.pick(); }
    else if (e.key === "Escape" && q) { e.preventDefault(); e.stopPropagation(); setQ(""); } // the page's Esc (back) only when the search is empty
  };
  const placeholder = { all: "Search a supplier, staff member, customer or unpaid expense", supplier: "Supplier name or mobile number", staff: "Staff name", refund: "Customer name or mobile number", expense: "Search unpaid expenses or what it was for" }[scope];
  const emptyText = fq.trim() ? "Nothing matches that." : { all: "", supplier: "No suppliers yet. Add one under Suppliers.", staff: "No staff member yet. Add staff under Settings, Users.", refund: "No customer has an advance held.", expense: "" }[scope];

  const tiles = [
    can.contacts && { p: "supplier" as const, label: "Supplier", sub: "for stock you bought" },
    can.expense && { p: "expense" as const, label: "Expense", sub: "rent, fuel, tea" },
    can.expense && { p: "staff" as const, label: "Salary", sub: "or an advance to staff" },
    can.refund && { p: "refund" as const, label: "Customer", sub: "give their advance back" },
    can.transfer && accounts.length > 1 && { p: "move" as const, label: "Move money", sub: "cash to bank, bank to cash" },
  ].filter((t): t is { p: Purpose; label: string; sub: string } => !!t);

  // the amount, how it was paid, More options and the button: shared by every payment to someone (and a new expense)
  const payForm = (o: { amountLabel: string; button: string; autoFocus?: boolean; payeePicker?: boolean }) => (
    <>
      <div>
        <AmountField sym={sym} value={amountText} onChange={setAmount} label={o.amountLabel} autoFocus={o.autoFocus} onEnter={() => { if (!pending && amount.gt(0.005) && method && !tooMuch) save(); }} />
        {owed && owed.gt(0.005) && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Chip on={amount.minus(owed).abs().lte(0.005)} onClick={() => setAmount(owed.toFixed(2))}>All {fmt(owed, sym)}</Chip>
            {quick.map((n) => <Chip key={n} on={amount.eq(n)} onClick={() => setAmount(String(n))}>{fmt(n, sym).replace(/\.00$/, "")}</Chip>)}
          </div>
        )}
      </div>

      <div>
        <span className={ask}>{receive ? "How did they pay?" : "Paid from"}</span>
        {visible.length === 0 ? <p className="text-[13.5px] text-stop">No way of paying is set up. Add one under Settings, Payment methods.</p> : (
          // up to four ways as buttons; with more, three and "Another way…" in the fourth place, so it stays one row (as on Add expense)
          <div className="grid gap-2">
          {!split && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-label="How it was paid">
            {visible.slice(0, visible.length > 4 ? 3 : 4).map((m) => <Choice key={m.id} on={method?.id === m.id} onClick={() => { setMethodId(m.id); setAccountId(""); }} className="!h-10"><span className="truncate">{m.name}</span></Choice>)}
            {visible.length > 4 && (
              <Select value={visible.slice(0, 3).some((m) => m.id === method?.id) ? "" : String(method?.id ?? "")} onChange={(e) => { if (e.target.value) { setMethodId(Number(e.target.value)); setAccountId(""); } }} aria-label="Another way it was paid"
                className={`!h-10 ${visible.slice(3).some((m) => m.id === method?.id) ? "!border-accent !bg-brand-soft font-medium !text-accent-2" : ""}`}>
                <option value="">Another way…</option>
                {visible.slice(3).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </Select>
            )}
          </div>}
          <MultiPayField split={split} total={amount.toFixed(2)} sym={sym} methods={visible} accounts={accounts} paying={!receive}
            onSplit={(l, sum) => { setSplit(l); if (l && amount.lte(0)) setAmount(sum.replace(/\.00$/, "")); }} />
          </div>
        )}
      </div>

      {effect && (
        <div className="flex items-start justify-between gap-3 rounded-lg bg-zebra px-3 py-2 text-[14px] text-ink-soft">
          <span>{effect}</span>
          {after && after.gt(0.005) && party?.kind !== "refund" && <b className="shrink-0 whitespace-nowrap text-ink">{receive ? "Still owes" : party?.kind === "unpaid" ? "Left to pay" : "You will owe"} {fmt(after, sym)}</b>}
        </div>
      )}

      <div className="border-t border-line-soft pt-2">
        <button type="button" onClick={() => setMore((v) => !v)} aria-expanded={more} className="flex w-full items-center justify-between gap-2 text-left text-[14px] font-semibold max-sm:min-h-11">
          <span>More options</span><Icon name="chevron" className={`h-4 w-4 shrink-0 text-ink-soft transition-transform ${more ? "rotate-180" : ""}`} />
        </button>
        {!more && <p className="truncate text-[12.5px] text-ink-soft">Today{locationName ? `, ${locationName}` : ""}, {split ? "several ways of paying" : <>{receive ? "into" : "from"} {methodAccounts.find((a) => a.id === account)?.name ?? accounts.find((a) => a.id === account)?.name ?? "the usual account"}</>}{o.payeePicker ? (payee ? `, to ${payee.name}` : ", paid to") : ""}, reference number{party?.kind === "unpaid" ? "" : ", note"}</p>}
        {more && (
          <div className="mt-2 grid gap-2">
            <div className="grid grid-cols-2 gap-2">
              {!split && methodAccounts.length > 0 && <Field label={receive ? "Into account" : "From account"}><Select value={String(account ?? "")} onChange={(e) => setAccountId(e.target.value)}>{methodAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>}
              {!split && <Field label="Reference number"><Input value={referenceNo} onChange={(e) => setReferenceNo(e.target.value)} placeholder="UTR, cheque or slip no." /></Field>}
            </div>
            {o.payeePicker && (
              <Field label="Paid to (optional)">
                {payee ? (
                  <div className="flex h-[38px] items-center gap-2 rounded-lg border border-line px-2.5 text-[14px]">
                    <span className="min-w-0 flex-1 truncate"><b className="font-medium">{payee.name}</b>{payee.sub && <span className="text-ink-soft">, {payee.sub}</span>}</span>
                    <button type="button" onClick={() => { setPayee(null); setPayeeQ(""); }} className="rounded p-0.5 text-ink-soft hover:bg-sel hover:text-ink" aria-label="Remove"><Icon name="x" className="h-4 w-4" /></button>
                  </div>
                ) : (
                  <div className="relative">
                    <Input value={payeeQ} onChange={(e) => { setPayeeQ(e.target.value); if (!e.target.value.trim()) setPayees([]); }} placeholder="A supplier, customer or staff member" />
                    {payeeQ.trim() && payees.length > 0 && (
                      <div className="absolute inset-x-0 top-full z-10 mt-1 overflow-hidden rounded-lg border border-line bg-white shadow-lg">
                        {payees.map((p) => <button key={`${p.kind}${p.id}`} type="button" onClick={() => { setPayee(p); setPayees([]); }} className={row}>{nameCell(p.name, p.sub)}</button>)}
                      </div>
                    )}
                  </div>
                )}
              </Field>
            )}
            {party?.kind !== "unpaid" && <Field label="Note"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>}
            <p className="text-[12.5px] text-ink-soft">It is dated today. For another date, use {o.payeePicker ? <Link href="/expenses/new" className="font-semibold text-accent hover:underline">the full expense form</Link> : <Link href={many} className="font-semibold text-accent hover:underline">Many payments at once</Link>}.</p>
          </div>
        )}
      </div>

      {tooMuch && <Alert>{tooMuch}</Alert>}
      {error && !tooMuch && <Alert>{error}</Alert>}
      <Button type="button" variant="money" data-hotkey="save" disabled={pending || amount.lte(0.005) || !method || !!tooMuch || !!splitProblem(split, amount, sym)} onClick={save} className="!h-[52px] w-full !text-[17px]">
        {pending ? "Saving" : amount.gt(0.005) ? `${o.button}, ${fmt(amount, sym)}` : o.button}
      </Button>
    </>
  );

  const shownHeads = view ? (allHeads || fq.trim() ? view.heads : view.heads.slice(0, 8)) : [];

  // Phones and tablets: one column, as before (the list goes once someone is picked). A desktop: the list stays on the
  // left and the payment is on the right (docs/mockups/money-desktop-two-panel.html).
  const headForm = !receive && !party && purpose === "expense" && head && can.payExpense ? (
    <Card className="flex flex-col gap-3" key={`head${head.id}`}>
      <div className="flex items-center gap-2.5 rounded-lg border border-line px-2.5 py-2">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-brand-soft text-[13px] font-semibold text-brand">{sym}</span>
        <span className="min-w-0 flex-1 leading-tight"><span className="block truncate text-[15px] font-semibold">{head.name}</span><span className="block truncate text-[13px] text-ink-soft">New expense, paid now</span></span>
      </div>
      {payForm({ amountLabel: "How much?", button: "Record expense", autoFocus: true, payeePicker: true })}
    </Card>
  ) : null;
  const moving = !receive && purpose === "move" && !party;
  // the right side on a phone: only when there is something to do there (on a desktop it always shows)
  const rightOnPhone = !!done || !!party || !!headForm || moving;
  const sidePanel = !done && !party && !headForm && !moving && (
    <Card className="max-lg:hidden">
      <div className="mb-3 grid grid-cols-2 gap-2">
        <div className="rounded-lg bg-zebra px-3 py-2"><span className="block text-[12.5px] text-ink-soft">{receive ? "Received today" : "Paid out today"}</span><b className="text-[18px] font-semibold tabular-nums">{day ? fmt(day.total, sym) : "…"}</b></div>
        <div className="rounded-lg bg-zebra px-3 py-2"><span className="block truncate text-[12.5px] text-ink-soft">{receive ? "Receipts" : "Payments"} today{locationName ? `, ${locationName}` : ""}</span><b className="text-[18px] font-semibold tabular-nums">{day ? day.count : "…"}</b></div>
      </div>
      {day && day.recent.length > 0 && (
        <>
          <span className={ask}>{receive ? "Received today" : "Paid today"}</span>
          <div className="text-[13.5px]">
            {day.recent.map((r) => (
              <div key={r.id} className="flex items-baseline justify-between gap-3 border-b border-line-soft py-1.5 last:border-b-0">
                <span className="min-w-0 truncate font-medium">{r.label}</span>
                <span className="shrink-0 text-ink-soft"><b className="font-semibold tabular-nums text-ink">{fmt(r.amount, sym)}</b>{r.method ? ` · ${r.method}` : ""} · {fmtTime(r.at, tz)}</span>
              </div>
            ))}
          </div>
        </>
      )}
      <div className="px-2 pb-2 pt-6 text-center text-[14px] text-ink-soft">
        <div className="mx-auto mb-2.5 flex h-11 w-11 items-center justify-center rounded-full bg-brand-soft text-[20px] font-semibold text-accent">{sym}</div>
        {receive ? <>Pick who paid on the left,<br />or search for them.</> : purpose === "expense" ? <>Pick what it was for on the left,<br />or pay an expense saved as not paid.</> : <>Pick who you are paying on the left,<br />or search for them.</>}
      </div>
    </Card>
  );

  return frame(
    <div className="lg:grid lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] lg:items-start lg:gap-4">
      <div className={done ? "max-lg:hidden" : ""}>
      {/* Make payment: one search, and the tiles that narrow it */}
      {!receive && (
        <Card className="mb-3">
          {(
            <div className={party ? "max-lg:hidden" : ""}><label className="mb-2.5 flex h-[38px] items-center gap-2 rounded-lg border border-line bg-white px-2.5 focus-within:border-accent focus-within:ring-[3px] focus-within:ring-accent/15 max-sm:h-12">
              <Icon name="search" className="h-4 w-4 shrink-0 text-ink-soft" />
              <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onSearchKey} autoFocus={!head} placeholder={purpose === "move" ? "Search a supplier, staff member, customer or unpaid expense" : placeholder} aria-label="Search" data-hotkey="search"
                onFocus={() => { if (purpose === "move") choose("move"); }}
                className="h-full min-w-0 flex-1 bg-transparent text-[14px] !outline-none placeholder:text-ink-soft/70 max-sm:text-[16px]" />
              {q && <button type="button" onClick={() => setQ("")} className="rounded p-0.5 text-ink-soft hover:bg-sel hover:text-ink" aria-label="Clear the search"><Icon name="x" className="h-4 w-4" /></button>}
            </label></div>
          )}
          {!party && scope === "all" && purpose !== "move" && !q.trim() && <span className={`${ask} lg:hidden`}>Or pick what you are paying for</span>}
          {(party || purpose || !q.trim()) && (
            <div className={`grid grid-cols-2 gap-2 ${GRID[tiles.length] ?? "sm:grid-cols-5"} ${tiles.length >= 4 ? "lg:grid-cols-5" : ""}`}>
              {tiles.map((t) => <Choice key={t.p} tall on={purpose === t.p} onClick={() => choose(t.p)}><b className="font-semibold">{t.label}</b><span className="text-[12.5px] text-ink-soft">{t.sub}</span></Choice>)}
            </div>
          )}
        </Card>
      )}

      {/* Make payment: what the search found (or, with nothing typed, who is waiting to be paid) */}
      {!receive && purpose !== "move" && purpose !== "expense" && (
        groups.length > 0 ? (
          <Card className={party ? "max-lg:hidden" : ""}>
            {scope === "all" && !fq.trim() && <span className={ask}>Waiting to be paid <small className="ml-1.5 text-[13px] font-normal text-ink-soft">tap one to pay it</small></span>}
            <ResultList groups={groups} flat={flat} hi={hi} row={row} stale={stale} sel={selKey} />
            {scope === "all" && !fq.trim() && day?.outstanding != null && Number(day.outstanding) > 0.005 && (
              <div className="flex justify-between px-0.5 pt-2 text-[13px] text-ink-soft"><span>{flat.length} waiting</span><span>Total to pay <b className="font-semibold tabular-nums text-ink">{fmt(day.outstanding, sym)}</b></span></div>
            )}
          </Card>
        ) : view && emptyText ? <Card className={party ? "max-lg:hidden" : ""}><p className="py-3 text-center text-[13.5px] text-ink-soft">{emptyText}</p></Card> : !view ? <Card className={party ? "max-lg:hidden" : ""}><p className="py-3 text-center text-[13.5px] text-ink-soft">Loading</p></Card> : null
      )}

      {/* Expense: anything saved as not paid, then a new one in three steps */}
      {!receive && purpose === "expense" && (
        <div className={party ? "max-lg:hidden" : ""}>
          {groups.length > 0 && (
            <Card className="mb-3">
              <span className={ask}>Not paid yet <small className="ml-1.5 text-[13px] font-normal text-ink-soft">{view!.unpaid.length} {view!.unpaid.length === 1 ? "expense" : "expenses"}</small></span>
              <ResultList groups={groups} flat={flat} hi={hi} row={row} stale={stale} sel={selKey} />
            </Card>
          )}
          <Card className="flex flex-col gap-3">
            {!can.payExpense ? (
              <p className="text-[14px] text-ink-soft">You can&apos;t record a paid expense. Save it on <Link href="/expenses/new" className="font-semibold text-accent hover:underline">the expense form</Link> as not paid.</p>
            ) : (
              <>
                <div>
                  <span className={ask}>{fq.trim() ? "New expense: matching" : "New expense: what was it for?"}</span>
                  {!view ? <p className="text-[13.5px] text-ink-soft">Loading</p> : (
                    <div className="flex flex-wrap gap-1.5">
                      {shownHeads.map((h) => <Chip key={h.id} on={!party && head?.id === h.id} onClick={() => { if (head?.id === h.id && !party) setHead(null); else pickHead(h); setError(null); }}>{h.name}</Chip>)}
                      {!fq.trim() && !allHeads && view.heads.length > 8 && <Chip on={false} onClick={() => setAllHeads(true)}>More…</Chip>}
                      {view.heads.length === 0 && !can.addHead && <span className="text-[13.5px] text-ink-soft">{fq.trim() ? "Nothing matches that." : "No expense heads yet. Ask the owner to add them under Settings."}</span>}
                      {can.addHead && newHead === null && <button type="button" onClick={() => setNewHead(q.trim())} className="h-[30px] rounded-full border border-dashed border-line bg-white px-3 text-[13.5px] font-semibold text-accent hover:border-accent max-sm:h-9">+ New head</button>}
                    </div>
                  )}
                  {newHead !== null && (
                    <div className="mt-2 flex gap-2">
                      <Input value={newHead} onChange={(e) => setNewHead(e.target.value)} autoFocus placeholder="For example, Shop cleaning" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addHead(); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setNewHead(null); } }} className="flex-1" />
                      <Button type="button" variant="secondary" onClick={() => setNewHead(null)}>Cancel</Button>
                      <Button type="button" variant="money" disabled={pending} onClick={addHead}>Add</Button>
                    </div>
                  )}
                </div>
                {!head && <p className="text-[12.5px] text-ink-soft">Pick what it was for, then type the amount. For another date, tax or paying later, use <Link href="/expenses/new" className="font-semibold text-accent hover:underline">the full expense form</Link>.</p>}
              </>
            )}
          </Card>
        </div>
      )}

      {/* Receive: who paid */}
      {receive && (
        <Card className={party ? "max-lg:hidden" : ""}>
          {adding ? (
            <>
              <span className={ask}>New customer</span>
              <div className="grid gap-2">
                <Input placeholder="Name" value={adding.name} autoFocus onChange={(e) => setAdding({ ...adding, name: e.target.value })} />
                <PhoneInput placeholder="Mobile number" defaultValue={adding.mobile} onPhoneChange={(m) => setAdding((a) => (a ? { ...a, mobile: m } : a))} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCustomer(); } }} />
                <div className="grid grid-cols-2 gap-2">
                  <Button type="button" variant="secondary" onClick={() => setAdding(null)}>Back</Button>
                  <Button type="button" variant="money" disabled={pending} onClick={addCustomer}>{pending ? "Saving" : "Add and continue"}</Button>
                </div>
                <p className="text-[12.5px] text-ink-soft">Money from someone with no unpaid bill is kept as their advance.</p>
              </div>
            </>
          ) : (
            <>
              <span className={ask}>Who paid?</span>
              <label className="flex h-[38px] items-center gap-2 rounded-lg border border-line bg-white px-2.5 focus-within:border-accent focus-within:ring-[3px] focus-within:ring-accent/15 max-sm:h-12">
                <Icon name="search" className="h-4 w-4 shrink-0 text-ink-soft" />
                <input value={q} onChange={(e) => setQ(e.target.value)} autoFocus={!party} placeholder="Name or mobile number" aria-label="Search" data-hotkey="search" className="h-full min-w-0 flex-1 bg-transparent text-[14px] !outline-none placeholder:text-ink-soft/70 max-sm:text-[16px]" />
              </label>
              {!q.trim() && (
                <div className="mt-2 flex gap-1 border-b border-line-soft" role="tablist">
                  {([["owe", "Owe you"], ["all", "All customers"]] as const).map(([k, label]) => (
                    <button key={k} type="button" role="tab" aria-selected={who === k} onClick={() => setWho(k)}
                      className={`-mb-px border-b-2 px-3 py-1.5 text-[13.5px] ${who === k ? "border-accent font-semibold text-accent-2" : "border-transparent font-medium text-ink-soft hover:text-ink"}`}>
                      {label}{k === "owe" && people && <span className="ml-1.5 rounded-full bg-zebra px-1.5 text-[12px] tabular-nums">{owing.length}</span>}
                    </button>
                  ))}
                </div>
              )}
              <div className="mt-2 overflow-hidden rounded-lg border border-line">
                {people === null && <p className="px-3 py-5 text-center text-[13.5px] text-ink-soft">Loading</p>}
                {people && shownPeople.length === 0 && <p className="px-3 py-5 text-center text-[13.5px] text-ink-soft">{q ? "Nobody matches that name or number." : who === "owe" && people.length ? "Nobody owes you anything." : "No customers yet."}</p>}
                {people && shownPeople.map((p) => {
                  const b = Number(p.balance);
                  return (
                    <button key={p.id} type="button" onClick={() => pick({ kind: "contact", id: p.id, name: p.name, sub: p.mobile })} className={`${row} ${party?.kind === "contact" && party.id === p.id ? "bg-brand-soft shadow-[inset_3px_0_0_var(--accent)]" : ""}`}>
                      {avatar(initials(p.name))}
                      {nameCell(p.name, p.mobile || "No mobile number")}
                      <span className="shrink-0 text-right leading-tight">
                        {b > 0.005 ? <><span className="block text-[14px] font-semibold tabular-nums text-stop">owes {fmt(b, sym)}</span>{p.days != null && p.days > 0 && <span className="block text-[12px] text-ink-soft">for {p.days} {p.days === 1 ? "day" : "days"}</span>}</>
                          : b < -0.005 ? <span className="text-[13px] text-ink-soft">advance {fmt(-b, sym)}</span>
                          : <span className="text-[13px] text-ink-soft">owes nothing</span>}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="mt-2 flex items-center justify-between gap-3">
                {can.addCustomer ? <button type="button" onClick={() => { const d = q.replace(/\D/g, ""); setAdding(d.length >= 6 && d.length === q.replace(/[\s+-]/g, "").length ? { name: "", mobile: d } : { name: q.trim(), mobile: "" }); }} className="text-[14px] font-semibold text-accent hover:underline">Add a new customer</button> : <span />}
                {day?.outstanding != null && Number(day.outstanding) > 0.005 && <span className="text-[13px] text-ink-soft">Total owed <b className="font-semibold tabular-nums text-ink">{fmt(day.outstanding, sym)}</b></span>}
              </div>
            </>
          )}
        </Card>
      )}

      </div>
      <div className={`lg:sticky lg:top-4 ${rightOnPhone ? "max-lg:mt-3" : "max-lg:hidden"}`}>
        {doneCard}
        {!done && headForm}
      {/* move money */}
        {!done && !receive && purpose === "move" && !party && (
        <Card className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-2">
            <Field label="Take it from"><Select value={fromId} onChange={(e) => setFromId(e.target.value)}><option value="">Pick an account</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
            <Field label="Put it into"><Select value={toId} onChange={(e) => setToId(e.target.value)}><option value="">Pick an account</option>{accounts.filter((a) => String(a.id) !== fromId).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
          </div>
          <AmountField sym={sym} value={amountText} onChange={setAmount} label="How much?" onEnter={() => { if (!pending && fromId && toId && amount.gt(0.005)) save(); }} />
          <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example, cash deposited at the bank" /></Field>
          {error && <Alert>{error}</Alert>}
          <Button type="button" variant="money" data-hotkey="save" disabled={pending || !fromId || !toId || amount.lte(0.005)} onClick={save} className="!h-[52px] w-full !text-[17px]">{pending ? "Saving" : amount.gt(0.005) ? `Move ${fmt(amount, sym)}` : "Move money"}</Button>
        </Card>
        )}

      {/* the amount and how it was paid */}
        {!done && party && (
        <Card className="flex flex-col gap-3" key={`${party.kind}${party.id}`}>
          <div className="flex items-center gap-2.5 rounded-lg border border-line px-2.5 py-2">
            <span className={`flex h-9 w-9 shrink-0 items-center justify-center bg-brand-soft text-[13px] font-semibold text-brand ${party.kind === "unpaid" ? "rounded-md" : "rounded-full"}`}>{party.kind === "unpaid" ? sym : initials(party.name)}</span>
            <span className="min-w-0 flex-1 leading-tight"><span className="block truncate text-[15px] font-semibold">{party.name}</span><span className="block truncate text-[13px] text-ink-soft">{party.sub || (party.kind === "staff" ? "Staff" : "No mobile number")}</span></span>
            {party.kind !== "staff" && (
              <span className="shrink-0 text-right leading-tight">
                <span className="block text-[12.5px] text-ink-soft">{party.kind === "refund" ? "Advance held" : party.kind === "unpaid" ? "Not paid" : owed && owed.lt(-0.005) ? (receive ? "Advance held" : "Advance with them") : receive ? "Owes you" : "You owe"}</span>
                <span className={`block text-[16px] font-semibold tabular-nums ${party.kind === "unpaid" ? "text-stop" : party.kind === "refund" ? "" : owed && owed.gt(0.005) ? (receive ? "text-stop" : "text-accent") : ""}`}>{owed ? fmt(owed.abs(), sym) : "…"}</span>
              </span>
            )}
            <Button type="button" variant="secondary" className="!h-[32px] !px-2.5 !text-[13px]" onClick={() => { setParty(null); clearMoney(); }}>Change</Button>
          </div>
          {info && info.bills.length > 0 && (
            <div className="-mt-1 text-[13.5px] text-ink-soft">
              {info.bills.map((b) => <div key={b.id} className="flex justify-between py-0.5"><span><span className="font-medium text-ink">{b.docNo ?? `#${b.id}`}</span>, {fmtDate(b.date, tz)}</span><span className="tabular-nums">{fmt(b.due, sym)} not paid</span></div>)}
              {info.more > 0 && <div className="py-0.5">and {info.more} more</div>}
            </div>
          )}
          {party.kind === "refund" && owed && owed.lte(0.005) && <Alert>No advance is held for {party.name}, so there is nothing to give back.</Alert>}
          {party.kind === "staff" && (
            <div>
              <span className={ask}>What is it?</span>
              <div className="grid grid-cols-3 gap-2">
                <Choice on={staffMode === "salary"} onClick={() => setStaffMode("salary")}>Salary</Choice>
                <Choice on={staffMode === "wage"} onClick={() => setStaffMode("wage")}>Daily wage</Choice>
                <Choice on={staffMode === "advance"} onClick={() => setStaffMode("advance")}>Advance</Choice>
              </div>
              <p className="mt-1.5 text-[12.5px] text-ink-soft">{staffMode === "advance" ? "Clears salary you already owe them first. The rest is an advance against their salary." : "Saved as a paid salary expense for this person."}</p>
            </div>
          )}
          {payForm({
            amountLabel: receive ? "How much did they pay?" : party.kind === "refund" ? "How much are you giving back?" : "How much?",
            button: party.kind === "refund" ? "Give back" : party.kind === "unpaid" ? "Pay expense" : "Record payment",
            autoFocus: true,
          })}
        </Card>
      )}
        {sidePanel}
      </div>
    </div>
  );
}

/** Grouped search rows; `hi` is the row the arrow keys are on (an index into `flat`). */
function ResultList({ groups, flat, hi, row, stale, sel }: { groups: Array<{ title: string | null; hits: Array<{ key: string; pick: () => void; node: React.ReactNode }> }>; flat: Array<{ key: string }>; hi: number; row: string; stale?: boolean; sel?: string | null }) {
  const at = hi >= 0 ? flat[hi]?.key : null;
  return (
    <div className={`overflow-hidden rounded-lg border border-line transition-opacity ${stale ? "opacity-50" : ""}`} aria-busy={stale}>
      {groups.map((g) => (
        <div key={g.title ?? "_"}>
          {g.title && <div className="border-b border-line-soft bg-zebra px-2.5 py-1 text-[12.5px] font-semibold text-ink-soft">{g.title}</div>}
          {g.hits.map((h) => <button key={h.key} type="button" onClick={h.pick} className={`${row} ${sel === h.key ? "bg-brand-soft shadow-[inset_3px_0_0_var(--accent)]" : at === h.key ? "bg-sel" : ""}`}>{h.node}</button>)}
        </div>
      ))}
    </div>
  );
}

/** Enter saves (when the button would): the keyboard path is search, ↓/Enter to pick, type the amount, Enter. */
function AmountField({ sym, value, onChange, label, autoFocus, onEnter }: { sym: string; value: string; onChange: (v: string) => void; label: string; autoFocus?: boolean; onEnter?: () => void }) {
  // The amount starts as everything owed, which arrives a moment after the field has focus: select it then, so the
  // first key typed replaces it instead of being added to the end (₹9,000 + "250" must not become 9000.00250).
  const ref = useRef<HTMLInputElement>(null);
  const typed = useRef<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && value !== typed.current && document.activeElement === el) el.select();
  }, [value]);
  return (
    <label className="block">
      <span className="mb-2 block text-[15px] font-semibold text-ink">{label}</span>
      <span className="relative block">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[20px] font-medium text-ink-soft">{sym}</span>
        <Input ref={ref} value={value} onChange={(e) => { typed.current = e.target.value.replace(/[^0-9.]/g, ""); onChange(e.target.value); }} onFocus={(e) => e.currentTarget.select()} onKeyDown={(e) => { if (e.key === "Enter" && onEnter) { e.preventDefault(); onEnter(); } }} inputMode="decimal" placeholder="0.00" autoFocus={autoFocus} className="!h-[50px] !pl-9 !text-[24px] font-semibold tabular-nums" />
      </span>
    </label>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" onClick={onClick} aria-pressed={on} className={`h-[30px] rounded-full border px-3 text-[13.5px] font-medium tabular-nums max-sm:h-9 ${on ? "border-brand bg-brand text-white" : "border-line-soft bg-zebra text-ink hover:border-line"}`}>{children}</button>;
}
