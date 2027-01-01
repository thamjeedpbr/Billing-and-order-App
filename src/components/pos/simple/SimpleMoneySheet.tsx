"use client";
import { MultiPayField, splitProblem, type SplitLine } from "@/components/payments/MultiPay";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import { counterBalance, counterParties, counterPayment, openBillsOf, type CounterParty, type OpenBill, type PartyGroup } from "@/lib/services/counter-money";
import { quickAddCustomerAction } from "@/lib/services/sales";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { useT } from "@/lib/i18n";
import { getAccountsForMethod, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { Avatar, Keypad, MethodButtons, PanelSheet, Seg } from "../PanelSheet";
import { PhoneInput } from "@/components/phone/PhoneInput";

type StaffMode = "salary" | "wage" | "advance";
const STAFF_MODES: Array<{ v: StaffMode; label: string }> = [{ v: "salary", label: "Salary" }, { v: "wage", label: "Daily wage" }, { v: "advance", label: "Advance" }];

/**
 * Simple POS › More › Receive money / Pay money (docs/mockups/pos-more-and-screens.html §2–3): pick who — the ones
 * owing most first — then the amount on a keypad, how, and one button. Posts a one-row receipt / payment voucher
 * (counter-money.ts), the same entry the Money window makes. Expenses are not paid here: Pay money links to Add expense.
 */
export function SimpleMoneySheet({ direction, sym, locationId, methods, accounts, canAddCustomer = false, pay = {}, onExpense, onClose }: {
  direction: "in" | "out";
  sym: string;
  locationId: number;
  methods: PaymentMethodOption[];
  accounts: PaymentAccountOption[];
  /** Receive only: add a new person (name + phone) on the spot — contact.customer.create. */
  canAddCustomer?: boolean;
  /** Pay only: which lists this user may pay from */
  pay?: { supplier?: boolean; staff?: boolean; refund?: boolean };
  /** Pay only: "Paying for tea, transport or rent?" opens Add expense instead */
  onExpense?: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const router = useRouter();
  const receive = direction === "in";
  const groups = useMemo(() => {
    const g: Array<{ v: PartyGroup; label: string }> = [];
    if (receive) g.push({ v: "owes", label: t("Owes money") }, { v: "all", label: t("All customers") });
    else {
      if (pay.supplier) g.push({ v: "supplier", label: t("Supplier") });
      if (pay.staff) g.push({ v: "staff", label: t("Staff") });
      if (pay.refund) g.push({ v: "refund", label: t("Advance back") });
    }
    return g;
  }, [receive, pay.supplier, pay.staff, pay.refund, t]);
  const [group, setGroup] = useState<PartyGroup>(groups[0]?.v ?? (receive ? "owes" : "supplier"));
  const [party, setParty] = useState<CounterParty | null>(null);
  // one key per entry (review M2): a retry after a lost answer posts it once; a new key after each save
  const moneyKey = useRef(crypto.randomUUID());
  const [q, setQ] = useState("");
  const [list, setList] = useState<{ key: string; rows: CounterParty[] } | null>(null);
  // balance and open bills of the picked contact, tagged with whose they are so a stale one never shows for the next person
  const [balOf, setBalOf] = useState<{ key: string; v: { balance: string; openBills: number }; bills: OpenBill[] } | null>(null);
  const partyKey = party ? `${party.kind}:${party.id}` : "";
  const bal = balOf && balOf.key === partyKey ? balOf : null;
  const [text, setText] = useState("");
  const [staffMode, setStaffMode] = useState<StaffMode>("salary");
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newMobile, setNewMobile] = useState("");
  const [done, setDone] = useState<{ docNo: string; amount: string; name: string } | null>(null);
  const [pending, start] = useTransition();

  // the list: search as you type (short debounce); a search looks across the whole group
  const listKey = `${group}|${q}`;
  useEffect(() => {
    if (party) return;
    let live = true;
    const h = setTimeout(() => {
      counterParties(q, direction, q.trim() && group === "owes" ? "all" : group)
        .then((rows) => { if (live) setList({ key: listKey, rows }); }).catch(() => { if (live) setList({ key: listKey, rows: [] }); });
    }, q ? 200 : 0);
    return () => { live = false; clearTimeout(h); };
  }, [q, direction, party, group, listKey]);
  const rows = list?.key === listKey ? list.rows : null;

  useEffect(() => {
    if (party?.kind !== "contact") return;
    let live = true;
    const key = `${party.kind}:${party.id}`;
    Promise.all([counterBalance(party.id, direction, party.refund === true), party.refund ? Promise.resolve({ bills: [], more: 0 }) : openBillsOf(party.id, direction)])
      .then(([b, o]) => { if (live && b) setBalOf({ key, v: b, bills: o.bills }); }).catch(() => {});
    return () => { live = false; };
  }, [party, direction]);

  const visible = useMemo(() => methods.filter((m) => m.kind !== "credit" && (m.kind === "cash" || getAccountsForMethod(m, accounts).length > 0)), [methods, accounts]);
  const ordered = useMemo(() => {
    const rank = (m: PaymentMethodOption) => ({ cash: 0, upi: 1, card: 2 } as Record<string, number>)[m.kind] ?? 9;
    return [...visible].sort((a, b) => rank(a) - rank(b));
  }, [visible]);
  const [split, setSplit] = useState<SplitLine[] | null>(null); // Multi-pay
  const pickMethod = (id: number) => { setMethodId(id); setSplit(null); };
  const [methodId, setMethodId] = useState<number | null>(ordered[0]?.id ?? null);
  const method = visible.find((m) => m.id === methodId) ?? null;
  const accountFor = (m: PaymentMethodOption) => m.defaultAccountId ?? getAccountsForMethod(m, accounts)[0]?.id ?? null;

  const owed = bal ? new Decimal(bal.v.balance) : null;
  const amount = text === "" || text === "." ? new Decimal(0) : new Decimal(text);
  const key = (k: string) => setText((v) => (k === "⌫" ? v.slice(0, -1) : v === "0" ? k : (v + k).replace(/^0+(?=\d)/, "")).slice(0, 10));
  const setAmount = (d: Decimal) => setText(d.toFixed(2).replace(/\.00$/, ""));
  const title = receive ? t("Receive money") : t("Pay money");
  const steps = [t("Who"), t("Amount")];

  const save = () => {
    if (!party) return;
    if (amount.lte(0.005)) return toast(t("Enter the amount"), "error");
    if (!method) return toast(t("Pick how"), "error");
    const wrong = splitProblem(split, amount, sym, { t });
    if (wrong) return toast(wrong, "error");
    start(async () => {
      const r = await counterPayment({ clientKey: moneyKey.current, direction, partyKind: party.kind, partyId: party.id, staffMode: party.kind === "staff" ? staffMode : null, amount: amount.toFixed(2), split, paymentMethodId: method.id, accountId: accountFor(method), locationId, note: null });
      if (!r.ok) return toast(r.error.message, "error");
      moneyKey.current = crypto.randomUUID();
      setDone({ docNo: r.data.docNo, amount: r.data.total, name: party.name });
      router.refresh();
    });
  };
  const back = () => { setSplit(null); setParty(null); setText(""); setStaffMode("salary"); };
  const again = () => { setDone(null); back(); setQ(""); };

  const startAdding = () => {
    // what was typed in the search becomes the phone (digits) or the name
    const typed = q.trim();
    if (/^[+\d\s-]{6,}$/.test(typed)) { setNewMobile(typed.replace(/[\s-]/g, "")); setNewName(""); } else { setNewName(typed); setNewMobile(""); }
    setAdding(true);
  };
  const addCustomer = () => {
    const name = newName.trim(), mobile = newMobile.trim();
    if (!name) return toast(t("Enter the name"), "error");
    if (!mobile) return toast(t("Enter a valid phone number"), "error");
    start(async () => {
      const r = await quickAddCustomerAction({ name, mobile });
      if (!r.ok) return toast((r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(", ") : r.error.message) || t("Could not add customer"), "error");
      setParty({ kind: "contact", id: r.data.id, name, sub: mobile });
      setAdding(false);
    });
  };

  const big = "h-14 w-full rounded-[12px] text-[18px] font-bold active:scale-[.99] disabled:active:scale-100";

  if (done) {
    return (
      <PanelSheet title={title} onClose={onClose} footer={
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={again} className={`${big} border-2 border-line bg-white text-brand`}>{receive ? t("Receive another") : t("Pay another")}</button>
          <button type="button" onClick={onClose} className={`${big} bg-accent text-white`}>{t("Done")}</button>
        </div>
      }>
        <div className="my-auto py-6 text-center">
          <div className="mx-auto mb-3 grid h-16 w-16 place-items-center rounded-full bg-accent text-[32px] text-white">✓</div>
          <div className="text-[22px] font-bold">{receive ? t("Received {amount}", { amount: fmt(done.amount, sym) }) : t("Paid {amount}", { amount: fmt(done.amount, sym) })}</div>
          <div className="mt-1 text-[16px] text-ink-soft">{receive ? t("from {name}", { name: done.name }) : t("to {name}", { name: done.name })} · {done.docNo}</div>
        </div>
      </PanelSheet>
    );
  }

  if (!party && adding) {
    return (
      <PanelSheet title={t("New customer")} onClose={onClose} onBack={() => setAdding(false)}
        footer={<button type="button" disabled={pending} onClick={addCustomer} className={`${big} bg-accent text-white disabled:opacity-40`}>{pending ? t("Saving…") : t("Add and continue")}</button>}>
        <p className="text-[15px] text-ink-soft">{t("New customer — name and phone are enough. Money with no bill to clear is kept as their advance.")}</p>
        <input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={t("Name")} className="h-14 w-full rounded-[12px] border border-line px-4 text-[18px] outline-none focus:border-accent" />
        <PhoneInput defaultValue={newMobile} onPhoneChange={setNewMobile} placeholder={t("Phone number")} className="!h-14 !rounded-r-[12px] !text-[18px]" />
      </PanelSheet>
    );
  }

  if (!party) {
    return (
      <PanelSheet title={title} steps={steps} step={0} onClose={onClose}>
        <div className="flex items-center gap-2 max-sm:flex-col max-sm:items-stretch">
          {groups.length > 1 && <Seg value={group} options={groups} onChange={(g) => setGroup(g)} />}
          <input
            autoFocus value={q} onChange={(e) => setQ(e.target.value)} type="search"
            placeholder={t("Name or phone")}
            className="h-11 min-w-0 flex-1 rounded-[10px] border border-line px-3 text-[16px] outline-none focus:border-accent"
          />
        </div>
        {receive && canAddCustomer && (
          <button type="button" onClick={startAdding} className="self-start text-[15px] font-semibold text-accent">+ {t("New customer")}</button>
        )}
        {!receive && onExpense && (
          <button type="button" onClick={onExpense} className="flex items-center gap-3 rounded-[12px] border border-dashed border-line px-4 py-3 text-left active:bg-zebra">
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-semibold">{t("Paying for tea, transport or rent?")}</span>
              <span className="block text-[13.5px] text-ink-soft">{t("Use Add expense — it keeps your expense heads")}</span>
            </span>
            <span className="shrink-0 text-[15px] font-semibold text-accent">{t("Add expense")} ›</span>
          </button>
        )}
        <div className="overflow-hidden rounded-[14px] border border-line">
          {rows === null && <div className="py-8 text-center text-[16px] text-ink-soft">{t("Loading…")}</div>}
          {rows?.length === 0 && (
            <div className="py-8 text-center text-[16px] text-ink-soft">
              {group === "owes" && !q ? t("Nobody owes you money") : group === "refund" && !q ? t("No customer has an advance with you") : t("Nothing found")}
            </div>
          )}
          {rows?.map((p) => {
            const due = p.due ? Number(p.due) : 0;
            // a customer row (Receive, or giving an advance back on Pay) reads their side; a supplier row reads ours
            const theirSide = receive || p.refund;
            const note = p.kind === "staff" ? t("Salary, daily wage or advance")
              : p.refund ? null
              : p.days != null ? t("oldest unpaid {n} days", { n: p.days }) : due > 0.005 ? null : t("Nothing owed");
            return (
              <button key={`${p.kind}:${p.id}:${p.refund ? "r" : ""}`} type="button" onClick={() => setParty(p)} className="flex min-h-[62px] w-full items-center gap-3 border-b border-line-soft bg-white px-3.5 text-left last:border-b-0 active:bg-brand-soft">
                <Avatar name={p.name} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[16.5px] font-semibold">{p.name}</span>
                  <span className="block truncate text-[13.5px] text-ink-soft">{[p.sub, note].filter(Boolean).join(" · ")}</span>
                </span>
                {p.kind === "contact" && Math.abs(due) > 0.005 && (
                  <span className="shrink-0 text-right">
                    <span className={`block text-[17px] font-bold tabular-nums ${due > 0 && theirSide ? "text-stop" : due > 0 ? "text-ink" : "text-ink-soft"}`}>{fmt(Math.abs(due).toFixed(2), sym)}</span>
                    <span className="block text-[12px] text-ink-soft">{due < 0 ? (theirSide ? t("Advance") : t("Paid ahead")) : theirSide ? t("owes") : t("you owe")}</span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </PanelSheet>
    );
  }

  const left = owed && !party.refund && owed.gt(0.005) ? owed.minus(amount) : null;
  const oldest = bal?.bills[0];
  const quick: Array<{ label: string; v: Decimal }> = [];
  if (owed && owed.gt(0.005)) quick.push({ label: t("All · {amount}", { amount: fmt(owed.toFixed(2), sym) }), v: owed });
  if (oldest && bal && bal.v.openBills > 1) quick.push({ label: t("Oldest bill · {amount}", { amount: fmt(oldest.due, sym) }), v: new Decimal(oldest.due) });

  return (
    <PanelSheet title={title} steps={steps} step={1} onClose={onClose} onBack={back} footer={
      <button type="button" disabled={pending || amount.lte(0.005) || !method} onClick={save} className={`${big} bg-accent text-white disabled:bg-[#c9d6ec]`}>
        {pending ? t("Saving…") : amount.lte(0.005) ? t("Enter the amount") : receive ? t("Receive {amount}", { amount: fmt(amount.toFixed(2), sym) }) : t("Pay {amount}", { amount: fmt(amount.toFixed(2), sym) })}
      </button>
    }>
      <div className="flex items-center gap-3 rounded-[14px] border border-line px-3.5 py-2.5">
        <Avatar name={party.name} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[16.5px] font-semibold">{party.name}</span>
          <span className="block truncate text-[13.5px] text-ink-soft">
            {party.kind === "staff" ? (party.sub ?? t("Staff"))
              : !bal ? "…"
              : party.refund ? (owed!.gt(0.005) ? t("Giving back their advance — up to {amount}", { amount: fmt(owed!.toFixed(2), sym) }) : t("No advance held for this customer — nothing to give back"))
              : owed!.lt(-0.005) ? t("Already paid ahead {amount}", { amount: fmt(owed!.neg().toFixed(2), sym) })
              : bal.v.openBills > 0 ? t("{n} not paid · oldest settled first", { n: bal.v.openBills }) + (oldest?.docNo ? ` · ${oldest.docNo}` : "")
              : owed!.gt(0.005) ? t("Owed from before — no open bills")
              : t("No unpaid bills — this will be kept as an advance")}
          </span>
        </span>
        {party.kind === "contact" && (
          <span className="shrink-0 text-right">
            <span className={`block text-[19px] font-bold tabular-nums ${owed && owed.gt(0.005) && !party.refund && receive ? "text-stop" : ""}`}>{owed ? fmt(Decimal.max(owed, 0).toFixed(2), sym) : "…"}</span>
            <span className="block text-[12px] text-ink-soft">{party.refund ? t("their advance") : receive ? t("owes") : t("you owe")}</span>
          </span>
        )}
      </div>

      {party.kind === "staff" && (
        <div>
          <Seg value={staffMode} options={STAFF_MODES.map((m) => ({ v: m.v, label: t(m.label) }))} onChange={setStaffMode} />
          <p className="mt-1.5 px-1 text-[13px] text-ink-soft">{staffMode === "advance" ? t("Clears their unpaid salary first; the rest is an advance against salary") : t("Recorded as a paid salary expense for this person")}</p>
        </div>
      )}

      <div className="flex items-center justify-between rounded-[12px] bg-zebra px-4 py-3">
        <span className="text-[16px] font-semibold text-ink-soft">{t("Amount")}</span>
        <span className="text-[32px] font-bold tabular-nums leading-none">{fmt(amount.toFixed(2), sym)}</span>
      </div>
      {(quick.length > 0 || left) && (
        <div className="flex flex-wrap items-center gap-2">
          {quick.map((x) => (
            <button key={x.label} type="button" onClick={() => setAmount(x.v)} className={`h-9 rounded-full border px-3.5 text-[14px] font-semibold ${amount.eq(x.v) ? "border-accent bg-brand-soft text-brand" : "border-line bg-white"}`}>{x.label}</button>
          ))}
          {left && amount.gt(0.005) && (
            <span className="ml-auto text-[14px] text-ink-soft">
              {left.gt(0.005) ? t("{amount} left after this", { amount: fmt(left.toFixed(2), sym) }) : left.lt(-0.005) ? t("{amount} kept as advance", { amount: fmt(left.neg().toFixed(2), sym) }) : t("All cleared")}
            </span>
          )}
        </div>
      )}
      <Keypad onKey={key} />
      <div>
        <div className="mb-1.5 text-[14px] font-semibold text-ink-soft">{t("How")}</div>
        <MethodButtons methods={ordered} value={split ? null : methodId} onChange={pickMethod} />
        <div className="mt-2"><MultiPayField simple split={split} total={amount.toFixed(2)} sym={sym} methods={ordered} accounts={accounts} paying={!receive}
          onSplit={(l, sum) => { setSplit(l); if (l && amount.lte(0)) setAmount(new Decimal(sum)); }} /></div>
      </div>
    </PanelSheet>
  );
}
