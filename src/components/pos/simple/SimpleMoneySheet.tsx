"use client";
import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import { counterBalance, counterParties, counterPayment, type CounterParty } from "@/lib/services/counter-money";
import { quickAddCustomerAction } from "@/lib/services/sales";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { useT } from "@/lib/i18n";
import { getAccountsForMethod, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { Sheet } from "../Sheet";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "00", "0", "⌫"] as const;
type StaffMode = "salary" | "wage" | "advance";
const STAFF_MODES: Array<{ v: StaffMode; label: string }> = [{ v: "salary", label: "Salary" }, { v: "wage", label: "Daily wage" }, { v: "advance", label: "Advance" }];
const ICON: Record<string, string> = { cash: "💵", upi: "📱", card: "💳", bank: "🏦", bank_transfer: "🏦", cheque: "📝" };

/**
 * Simple POS › More › Receive money / Pay money: pick who, see what they owe, type the amount, pick how, done.
 * Posts a one-row receipt / payment voucher (counter-money.ts) — the same entry the Money window makes.
 */
export function SimpleMoneySheet({ direction, sym, locationId, methods, accounts, canAddCustomer = false, onClose }: {
  direction: "in" | "out";
  sym: string;
  locationId: number;
  methods: PaymentMethodOption[];
  accounts: PaymentAccountOption[];
  /** Receive only: add a new person (name + phone) on the spot — contact.customer.create. */
  canAddCustomer?: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const router = useRouter();
  const receive = direction === "in";
  const [party, setParty] = useState<CounterParty | null>(null);
  const [q, setQ] = useState("");
  const [list, setList] = useState<CounterParty[] | null>(null);
  // balance of the picked contact, tagged with whose it is so a stale one never shows for the next person
  const [balOf, setBalOf] = useState<{ key: string; v: { balance: string; openBills: number } } | null>(null);
  const partyKey = party ? `${party.kind}:${party.id}` : "";
  const bal = balOf && balOf.key === partyKey ? balOf.v : null;
  const [text, setText] = useState("");
  const [staffMode, setStaffMode] = useState<StaffMode>("salary");
  // new person (Receive): name + phone only
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newMobile, setNewMobile] = useState("");
  const [done, setDone] = useState<{ docNo: string; amount: string; name: string } | null>(null);
  const [pending, start] = useTransition();

  // search as you type (short debounce)
  useEffect(() => {
    if (party) return;
    let live = true;
    const h = setTimeout(() => { counterParties(q, direction).then((r) => { if (live) setList(r); }).catch(() => { if (live) setList([]); }); }, q ? 200 : 0);
    return () => { live = false; clearTimeout(h); };
  }, [q, direction, party]);

  // balance of the picked contact
  useEffect(() => {
    if (party?.kind !== "contact") return;
    let live = true;
    const key = `${party.kind}:${party.id}`;
    counterBalance(party.id, direction, party.refund === true).then((b) => { if (live) setBalOf(b ? { key, v: b } : null); }).catch(() => {});
    return () => { live = false; };
  }, [party, direction]);

  const visible = useMemo(() => methods.filter((m) => m.kind !== "credit" && (m.kind === "cash" || getAccountsForMethod(m, accounts).length > 0)), [methods, accounts]);
  const rank = (m: PaymentMethodOption) => ({ cash: 0, upi: 1, card: 2 } as Record<string, number>)[m.kind] ?? 9;
  const ordered = [...visible].sort((a, b) => rank(a) - rank(b));
  const [methodId, setMethodId] = useState<number | null>(ordered[0]?.id ?? null);
  const method = visible.find((m) => m.id === methodId) ?? null;
  const accountFor = (m: PaymentMethodOption) => m.defaultAccountId ?? getAccountsForMethod(m, accounts)[0]?.id ?? null;

  const owed = bal ? new Decimal(bal.balance) : null;
  const amount = text === "" ? new Decimal(0) : new Decimal(text);
  const key = (k: string) => setText((v) => (k === "⌫" ? v.slice(0, -1) : v === "0" ? k : (v + k).replace(/^0+(?=\d)/, "")).slice(0, 10));
  const title = receive ? t("Receive money") : t("Pay money");

  const save = () => {
    if (!party) return toast(receive ? t("Pick the customer") : t("Pick who you are paying"), "error");
    if (amount.lte(0.005)) return toast(t("Enter the amount"), "error");
    if (!method) return toast(t("Pick how"), "error");
    start(async () => {
      const r = await counterPayment({ direction, partyKind: party.kind, partyId: party.id, staffMode: party.kind === "staff" ? staffMode : null, amount: amount.toFixed(2), paymentMethodId: method.id, accountId: accountFor(method), locationId, note: null });
      if (!r.ok) return toast(r.error.message, "error");
      setDone({ docNo: r.data.docNo, amount: r.data.total, name: party.name });
      router.refresh();
    });
  };

  const again = () => { setDone(null); setParty(null); setText(""); setQ(""); setStaffMode("salary"); };

  const startAdding = () => {
    // what was typed in the search becomes the phone (digits) or the name
    const typed = q.trim();
    if (/^[+\d\s-]{6,}$/.test(typed)) { setNewMobile(typed.replace(/[\s-]/g, "")); setNewName(""); } else { setNewName(typed); setNewMobile(""); }
    setAdding(true);
  };
  const addCustomer = () => {
    const name = newName.trim(), mobile = newMobile.trim();
    if (!name) return toast(t("Enter the name"), "error");
    if (!/^\+?\d{6,15}$/.test(mobile)) return toast(t("Enter a valid phone number"), "error");
    start(async () => {
      const r = await quickAddCustomerAction({ name, mobile });
      if (!r.ok) return toast((r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(", ") : r.error.message) || t("Could not add customer"), "error");
      setParty({ kind: "contact", id: r.data.id, name, sub: mobile });
      setAdding(false);
    });
  };

  if (done) {
    return (
      <Sheet title={title} onClose={onClose} width="w-[520px]" zIndex="z-[160]">
        <div className="py-4 text-center">
          <div className="mx-auto mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-accent text-[34px] text-white">✓</div>
          <div className="text-[22px] font-bold">{receive ? t("Received {amount}", { amount: fmt(done.amount, sym) }) : t("Paid {amount}", { amount: fmt(done.amount, sym) })}</div>
          <div className="mt-1 text-[16px] text-ink-soft">{receive ? t("from {name}", { name: done.name }) : t("to {name}", { name: done.name })} · {done.docNo}</div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={again} className="h-14 rounded-2xl bg-white text-[17px] font-semibold ring-1 ring-line active:bg-zebra">{receive ? t("Receive another") : t("Pay another")}</button>
          <button type="button" onClick={onClose} className="h-14 rounded-2xl bg-brand text-[17px] font-bold text-white active:scale-[.98]">{t("Done")}</button>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet title={title} onClose={onClose} width="w-[560px]" zIndex="z-[160]">
      {!party && adding ? (
        <>
          <p className="mb-3 text-[15px] text-ink-soft">{t("New customer — name and phone are enough. Money with no bill to clear is kept as their advance.")}</p>
          <input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={t("Name")} className="mb-2 h-14 w-full rounded-2xl border border-line px-4 text-[18px] outline-none focus:border-accent" />
          <input value={newMobile} onChange={(e) => setNewMobile(e.target.value)} inputMode="tel" placeholder={t("Phone number")} className="mb-3 h-14 w-full rounded-2xl border border-line px-4 text-[18px] outline-none focus:border-accent" />
          <button type="button" disabled={pending} onClick={addCustomer} className="h-14 w-full rounded-2xl bg-brand text-[18px] font-bold text-white active:scale-[.98] disabled:opacity-40">{pending ? t("Saving…") : t("Add and continue")}</button>
          <button type="button" onClick={() => setAdding(false)} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("Cancel")}</button>
        </>
      ) : !party ? (
        <>
          <input
            autoFocus value={q} onChange={(e) => setQ(e.target.value)}
            placeholder={receive ? t("Search customer by name or phone") : t("Search supplier, customer, staff or expense")}
            className="mb-3 h-14 w-full rounded-2xl border border-line px-4 text-[18px] outline-none focus:border-accent"
          />
          {receive && canAddCustomer && (
            <button type="button" onClick={startAdding} className="mb-2 flex h-14 w-full items-center justify-center gap-2 rounded-2xl bg-brand-soft text-[17px] font-semibold text-brand-2 active:scale-[.98]">
              + {t("New customer")}
            </button>
          )}
          <div className="grid max-h-[50vh] gap-2 overflow-auto">
            {list === null && <div className="py-6 text-center text-[16px] text-ink-soft">{t("Loading…")}</div>}
            {list?.length === 0 && <div className="py-6 text-center text-[16px] text-ink-soft">{t("Nothing found")}</div>}
            {list?.map((p) => (
              <button key={`${p.kind}:${p.id}`} type="button" onClick={() => setParty(p)} className="flex min-h-[60px] items-center justify-between rounded-2xl bg-white px-4 text-left ring-1 ring-line active:bg-brand-soft">
                <span className="min-w-0">
                  <span className="block truncate text-[17px] font-semibold">{p.name}</span>
                  {p.sub && <span className="block text-[14px] text-ink-soft">{p.sub}</span>}
                </span>
                {p.kind !== "contact" && <span className="rounded-full bg-zebra px-3 py-1 text-[13px] font-semibold text-ink-soft">{p.kind === "staff" ? t("Staff") : t("Expense")}</span>}
                {p.kind === "contact" && p.due && Math.abs(Number(p.due)) > 0.005 && (
                  // a customer row (Receive, or giving an advance back on Pay) reads their side; a supplier row reads ours
                  <span className="ml-3 shrink-0 text-right">
                    <span className="block text-[12.5px] text-ink-soft">{Number(p.due) < 0 ? (receive || p.refund ? t("Advance") : t("Paid ahead")) : receive || p.refund ? t("Owes you") : t("You owe")}</span>
                    <span className={`block text-[17px] font-bold tabular-nums ${Number(p.due) > 0 ? "text-stop" : "text-ink-soft"}`}>{fmt(Math.abs(Number(p.due)).toFixed(2), sym)}</span>
                  </span>
                )}
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <button type="button" onClick={() => { setParty(null); setText(""); }} className="mb-1 flex w-full items-center justify-between rounded-2xl bg-white px-4 py-3 text-left ring-1 ring-line active:bg-zebra">
            <span className="min-w-0">
              <span className="block truncate text-[17px] font-semibold">{party.name}</span>
              <span className="block text-[14px] text-brand">{t("Change")}</span>
            </span>
            {party.kind === "contact" && (
              <span className="text-right">
                <span className="block text-[13px] text-ink-soft">{party.refund ? t("Their advance") : receive ? t("Owes you") : t("You owe")}</span>
                <span className={`block text-[20px] font-bold tabular-nums ${owed && owed.gt(0.005) && !party.refund ? "text-stop" : ""}`}>{owed ? fmt(Decimal.max(owed, 0).toFixed(2), sym) : "…"}</span>
              </span>
            )}
          </button>
          {party.refund && bal && (
            <p className="mb-3 px-1 text-[13px] text-ink-soft">
              {owed!.gt(0.005) ? t("Giving back their advance — up to {amount}", { amount: fmt(owed!.toFixed(2), sym) }) : t("No advance held for this customer — nothing to give back")}
            </p>
          )}
          {party.kind === "contact" && !party.refund && bal && (
            <p className="mb-3 px-1 text-[13px] text-ink-soft">
              {owed!.lt(-0.005)
                ? t("Already paid ahead {amount}", { amount: fmt(owed!.neg().toFixed(2), sym) })
                : bal.openBills > 0 ? t("{n} unpaid bills · oldest settled first", { n: bal.openBills }) : t("No unpaid bills — this will be kept as an advance")}
            </p>
          )}
          {party.kind === "expense" && <p className="mb-3 px-1 text-[13px] text-ink-soft">{t("Recorded as a paid expense")}</p>}
          {party.kind === "staff" && (
            <>
              <div className="mb-1 mt-2 grid grid-cols-3 gap-2">
                {STAFF_MODES.map((m) => (
                  <button key={m.v} type="button" onClick={() => setStaffMode(m.v)} className={`h-12 rounded-2xl text-[16px] font-bold active:scale-95 ${staffMode === m.v ? "bg-brand text-white shadow" : "bg-white text-ink ring-1 ring-line"}`}>{t(m.label)}</button>
                ))}
              </div>
              <p className="mb-3 px-1 text-[13px] text-ink-soft">{staffMode === "advance" ? t("Clears their unpaid salary first; the rest is an advance against salary") : t("Recorded as a paid salary expense for this person")}</p>
            </>
          )}

          <div className="mb-2 flex items-center justify-between rounded-2xl bg-zebra px-5 py-3">
            <span className="text-[16px] font-semibold">{t("Amount")}</span>
            <span className="text-[34px] font-black tabular-nums leading-none">{fmt(amount.toFixed(2), sym)}</span>
          </div>
          {owed && owed.gt(0.005) && (
            <button type="button" onClick={() => setText(owed.toFixed(2).replace(/\.00$/, ""))} className="mb-2 h-10 rounded-full bg-brand-soft px-4 text-[15px] font-semibold text-brand-2 active:scale-95">
              {t("Full {amount}", { amount: fmt(owed.toFixed(2), sym) })}
            </button>
          )}
          <div className="mb-3 grid grid-cols-6 gap-1.5">
            {KEYS.map((k) => (
              <button key={k} type="button" onClick={() => key(k)} aria-label={k === "⌫" ? t("Delete") : k} className="h-12 rounded-xl border border-line bg-white text-[20px] font-semibold tabular-nums active:bg-brand-soft">{k}</button>
            ))}
          </div>
          <div className="mb-1 text-[14px] font-semibold text-ink-soft">{t("How")}</div>
          <div className="mb-4 grid grid-cols-3 gap-2">
            {ordered.map((m) => (
              <button key={m.id} type="button" onClick={() => setMethodId(m.id)} className={`h-14 rounded-2xl text-[17px] font-bold transition active:scale-95 ${methodId === m.id ? "bg-brand text-white shadow" : "bg-white text-ink ring-1 ring-line"}`}>
                {ICON[m.kind] ?? "💰"} {t(m.name)}
              </button>
            ))}
          </div>
          <button type="button" disabled={pending} onClick={save} className="h-[68px] w-full rounded-2xl bg-accent text-[21px] font-black text-white shadow-lg active:scale-[.98] disabled:opacity-40">
            {pending ? t("Saving…") : receive ? t("✓ RECEIVE {amount}", { amount: fmt(amount.toFixed(2), sym) }) : t("✓ PAY {amount}", { amount: fmt(amount.toFixed(2), sym) })}
          </button>
        </>
      )}
      <button type="button" onClick={onClose} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("← Back")}</button>
    </Sheet>
  );
}
