"use client";
import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import { counterBalance, counterParties, counterPayment, counterTransfer, duesParties, openBillsOf, type CounterParty, type DuesParty, type OpenBill } from "@/lib/services/counter-money";
import { quickAddCustomerAction } from "@/lib/services/sales";
import { Alert, Button, Card, Choice, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { getAccountsForMethod, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { initials } from "@/components/sales/CustomerPicker";
import { PhoneInput } from "@/components/phone/PhoneInput";

type Purpose = "supplier" | "staff" | "move";
type StaffMode = "salary" | "wage" | "advance";
type Picked = { kind: "contact" | "staff"; id: number; name: string; sub: string | null };
const D = (v: string | number | null | undefined) => { try { const d = new Decimal(v === "" || v == null ? 0 : v); return d.isFinite() ? d : new Decimal(0); } catch { return new Decimal(0); } };
const OFFLINE = "Could not reach the server. Check the connection and try again.";

/**
 * Receive payment / Make payment for the office (docs/mockups/simple-everyday.html, mock-ups 2 and 3): pick who, see
 * what is owed, confirm the amount and how it was paid, one button. It posts the same one-row voucher as the Simple
 * POS sheet (counter-money.ts), dated today. Many entries at once, another date, or money against a ledger stay on the
 * Money window ("Many payments at once").
 */
export function SimpleMoney({ direction, sym, locationId, locationName, methods, accounts, can, initialContact = null }: {
  direction: "in" | "out"; sym: string; locationId: number; locationName: string | null;
  methods: PaymentMethodOption[]; accounts: PaymentAccountOption[];
  can: { contacts: boolean; addCustomer: boolean; expense: boolean; transfer: boolean };
  /** Opened for one person (?contact=): that person is already picked. */
  initialContact?: { id: number; name: string; mobile: string | null } | null;
}) {
  const tz = useTimeZone();
  const router = useRouter();
  const receive = direction === "in";
  const title = receive ? "Receive payment" : "Make payment";
  const many = `/money?tab=${receive ? "receive" : "pay"}`;
  const [pending, start] = useTransition();

  // ---- what is being paid for (Make payment only) ----
  const [purpose, setPurpose] = useState<Purpose | null>(receive || initialContact ? "supplier" : null);
  // ---- who ----
  const [party, setParty] = useState<Picked | null>(initialContact ? { kind: "contact", id: initialContact.id, name: initialContact.name, sub: initialContact.mobile } : null);
  const [q, setQ] = useState("");
  const [people, setPeople] = useState<DuesParty[] | null>(null);
  const [staff, setStaff] = useState<CounterParty[] | null>(null);
  const picking = !party && (receive || purpose === "supplier" || purpose === "staff");
  useEffect(() => {
    if (!picking) return;
    let live = true;
    const h = setTimeout(() => {
      if (purpose === "staff") counterParties(q, "out").then((r) => { if (live) setStaff(r.filter((p) => p.kind === "staff")); }).catch(() => { if (live) setStaff([]); });
      else duesParties(q, direction).then((r) => { if (live) setPeople(r); }).catch(() => { if (live) setPeople([]); });
    }, q ? 200 : 0);
    return () => { live = false; clearTimeout(h); };
  }, [q, direction, picking, purpose]);

  // what the picked person owes (or is owed) and their unpaid bills, tagged with whose they are
  const [owedOf, setOwedOf] = useState<{ id: number; balance: string; bills: OpenBill[]; more: number } | null>(null);
  const contactId = party?.kind === "contact" ? party.id : null;
  useEffect(() => {
    if (!contactId) return;
    let live = true;
    Promise.all([counterBalance(contactId, direction), openBillsOf(contactId, direction)])
      .then(([b, o]) => { if (live && b) setOwedOf({ id: contactId, balance: b.balance, bills: o.bills, more: o.more }); })
      .catch(() => {});
    return () => { live = false; };
  }, [contactId, direction]);
  const info = owedOf && owedOf.id === contactId ? owedOf : null;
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
  const [note, setNote] = useState("");
  const [referenceNo, setReferenceNo] = useState("");
  const [more, setMore] = useState(false);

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
  const reset = () => { setDone(null); setParty(null); setPurpose(receive ? "supplier" : null); setText(""); setTouched(false); setQ(""); setNote(""); setReferenceNo(""); setError(null); setFromId(""); setToId(""); setStaffMode("salary"); };

  const save = () => {
    setError(null);
    if (amount.lte(0.005)) return setError("Type the amount.");
    start(async () => {
      try {
        if (purpose === "move") {
          const r = await counterTransfer({ fromAccountId: fromId, toAccountId: toId, amount: amount.toFixed(2), locationId, note: note || null });
          if (!r.ok) return setError(r.error.message);
          const name = (id: string) => accounts.find((a) => String(a.id) === id)?.name ?? "account";
          setDone({ docNo: r.data.docNo, amount: r.data.total, line: `Moved from ${name(fromId)} to ${name(toId)}`, contactId: null });
        } else {
          if (!party) return setError(receive ? "Pick who paid." : "Pick who you are paying.");
          if (!method) return setError("Pick how it was paid.");
          const r = await counterPayment({ direction, partyKind: party.kind, partyId: party.id, staffMode: party.kind === "staff" ? staffMode : null, amount: amount.toFixed(2), paymentMethodId: method.id, accountId: account, locationId, note: note || null, referenceNo: referenceNo || null });
          if (!r.ok) return setError(r.error.message);
          setDone({ docNo: r.data.docNo, amount: r.data.total, line: receive ? `Received from ${party.name}` : `Paid to ${party.name}`, contactId: party.kind === "contact" ? party.id : null });
        }
        router.refresh();
      } catch { setError(OFFLINE); }
    });
  };

  // ---- what the money does, in plain words ----
  const after = owed ? owed.minus(amount) : null;
  const effect = (() => {
    if (!info || !owed || amount.lte(0.005)) return null;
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
  const frame = (children: React.ReactNode) => (
    <div className="mx-auto w-full max-w-[520px]">
      <div className="mb-3 flex items-center gap-2">
        <Link href="/dashboard" data-hotkey="cancel" className="-ml-1 rounded-md p-1 text-ink-soft hover:bg-sel hover:text-ink" title="Back (Esc)" aria-label="Back"><Icon name="back" className="h-[18px] w-[18px]" /></Link>
        <h1 className="text-[22px] font-semibold tracking-tight">{title}</h1>
        <span className="flex-1" />
        <Link href={many} className="text-[13.5px] font-semibold text-accent hover:underline">Many payments at once</Link>
      </div>
      {children}
    </div>
  );
  const ask = "mb-2 block text-[15.5px] font-semibold";

  if (done) {
    return frame(
        <Card className="text-center">
          <div className="mx-auto mb-3 mt-2 flex h-12 w-12 items-center justify-center rounded-full bg-brand-soft text-accent"><Icon name="check" className="h-6 w-6" /></div>
          <div className="text-[26px] font-semibold tabular-nums tracking-tight">{fmt(done.amount, sym)}</div>
          <div className="mt-0.5 text-[15px]">{done.line}</div>
          <div className="mt-0.5 text-[13px] text-ink-soft">Saved as {done.docNo}</div>
          <div className="mt-4 grid grid-cols-2 gap-2">
            <Button type="button" variant="secondary" onClick={reset}>{receive ? "Receive another" : "Make another"}</Button>
            {done.contactId ? <LinkButton href={`/contacts/${done.contactId}`} variant="primary">Open their account</LinkButton> : <LinkButton href="/dashboard" variant="primary">Done</LinkButton>}
          </div>
        </Card>
    );
  }

  return frame(<>
      {/* Make payment: first what the money is for */}
      {!receive && !party && (
        <Card className="mb-3">
          <span className={ask}>What are you paying for?</span>
          <div className="grid grid-cols-2 gap-2">
            {can.contacts && <Choice tall on={purpose === "supplier"} onClick={() => { setPurpose("supplier"); setQ(""); }}><b className="font-semibold">A supplier</b><span className="text-[12.5px] text-ink-soft">for stock you bought</span></Choice>}
            {can.expense && <Link href="/expenses/new" className="flex min-h-[52px] flex-col items-center justify-center rounded-lg border border-line bg-white px-2 py-1.5 text-center text-[14px] leading-tight hover:border-[#b9c6d8]"><b className="font-semibold">An expense</b><span className="text-[12.5px] text-ink-soft">rent, fuel, tea</span></Link>}
            {can.expense && <Choice tall on={purpose === "staff"} onClick={() => { setPurpose("staff"); setQ(""); }}><b className="font-semibold">Salary</b><span className="text-[12.5px] text-ink-soft">or an advance to staff</span></Choice>}
            {can.transfer && accounts.length > 1 && <Choice tall on={purpose === "move"} onClick={() => setPurpose("move")}><b className="font-semibold">Move money</b><span className="text-[12.5px] text-ink-soft">cash to bank, bank to cash</span></Choice>}
          </div>
        </Card>
      )}

      {/* who */}
      {picking && (
        <Card>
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
              <span className={ask}>{receive ? "Who paid?" : purpose === "staff" ? "Which staff member?" : "Who are you paying?"}</span>
              <label className="flex h-[38px] items-center gap-2 rounded-lg border border-line bg-white px-2.5 focus-within:border-accent focus-within:ring-[3px] focus-within:ring-accent/15 max-sm:h-12">
                <Icon name="search" className="h-4 w-4 shrink-0 text-ink-soft" />
                <input value={q} onChange={(e) => setQ(e.target.value)} autoFocus placeholder={purpose === "staff" ? "Staff name" : "Name or mobile number"} aria-label="Search" className="h-full min-w-0 flex-1 bg-transparent text-[14px] !outline-none placeholder:text-ink-soft/70 max-sm:text-[16px]" />
              </label>
              <div className="mt-2 overflow-hidden rounded-lg border border-line">
                {purpose === "staff" ? (
                  <>
                    {staff === null && <p className="px-3 py-5 text-center text-[13.5px] text-ink-soft">Loading</p>}
                    {staff?.length === 0 && <p className="px-3 py-5 text-center text-[13.5px] text-ink-soft">No staff member matches. Add staff under Settings, Users.</p>}
                    {staff?.map((p) => (
                      <button key={p.id} type="button" onClick={() => setParty({ kind: "staff", id: p.id, name: p.name, sub: p.sub })} className="flex w-full items-center gap-2.5 border-b border-line-soft px-2.5 py-2 text-left last:border-b-0 hover:bg-zebra">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-soft text-[12px] font-semibold text-brand">{initials(p.name)}</span>
                        <span className="min-w-0 flex-1 leading-tight"><span className="block truncate text-[14.5px] font-medium">{p.name}</span>{p.sub && <span className="block truncate text-[12.5px] text-ink-soft">{p.sub}</span>}</span>
                      </button>
                    ))}
                  </>
                ) : (
                  <>
                    {people === null && <p className="px-3 py-5 text-center text-[13.5px] text-ink-soft">Loading</p>}
                    {people?.length === 0 && <p className="px-3 py-5 text-center text-[13.5px] text-ink-soft">{q ? "Nobody matches that name or number." : receive ? "No customers yet." : "No suppliers yet. Add one under Suppliers."}</p>}
                    {people?.map((p) => {
                      const b = Number(p.balance);
                      return (
                        <button key={p.id} type="button" onClick={() => setParty({ kind: "contact", id: p.id, name: p.name, sub: p.mobile })} className="flex w-full items-center gap-2.5 border-b border-line-soft px-2.5 py-2 text-left last:border-b-0 hover:bg-zebra">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-soft text-[12px] font-semibold text-brand">{initials(p.name)}</span>
                          <span className="min-w-0 flex-1 leading-tight"><span className="block truncate text-[14.5px] font-medium">{p.name}</span><span className="block truncate text-[12.5px] text-ink-soft">{p.mobile || "No mobile number"}</span></span>
                          <span className="shrink-0 text-right leading-tight">
                            {b > 0.005 ? <><span className={`block text-[14px] font-semibold tabular-nums ${receive ? "text-stop" : "text-accent"}`}>{receive ? "owes" : "you owe"} {fmt(b, sym)}</span>{p.days != null && p.days > 0 && <span className="block text-[12px] text-ink-soft">for {p.days} {p.days === 1 ? "day" : "days"}</span>}</>
                              : b < -0.005 ? <span className="text-[13px] text-ink-soft">advance {fmt(-b, sym)}</span>
                              : <span className="text-[13px] text-ink-soft">{receive ? "owes nothing" : "nothing owed"}</span>}
                          </span>
                        </button>
                      );
                    })}
                  </>
                )}
              </div>
              {receive && can.addCustomer && (
                <button type="button" onClick={() => { const d = q.replace(/\D/g, ""); setAdding(d.length >= 6 && d.length === q.replace(/[\s+-]/g, "").length ? { name: "", mobile: d } : { name: q.trim(), mobile: "" }); }} className="mt-2 text-[14px] font-semibold text-accent hover:underline">Add a new customer</button>
              )}
            </>
          )}
        </Card>
      )}

      {/* move money */}
      {purpose === "move" && (
        <Card className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-2">
            <Field label="Take it from"><Select value={fromId} onChange={(e) => setFromId(e.target.value)}><option value="">Pick an account</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
            <Field label="Put it into"><Select value={toId} onChange={(e) => setToId(e.target.value)}><option value="">Pick an account</option>{accounts.filter((a) => String(a.id) !== fromId).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
          </div>
          <AmountField sym={sym} value={amountText} onChange={setAmount} label="How much?" />
          <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example, cash deposited at the bank" /></Field>
          {error && <Alert>{error}</Alert>}
          <Button type="button" variant="money" disabled={pending || !fromId || !toId || amount.lte(0.005)} onClick={save} className="!h-[52px] w-full !text-[17px]">{pending ? "Saving" : amount.gt(0.005) ? `Move ${fmt(amount, sym)}` : "Move money"}</Button>
          <Button type="button" variant="ghost" onClick={reset}>Back</Button>
        </Card>
      )}

      {/* the amount and how it was paid */}
      {party && (
        <Card className="flex flex-col gap-3">
          <div className="flex items-center gap-2.5 rounded-lg border border-line px-2.5 py-2">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-soft text-[13px] font-semibold text-brand">{initials(party.name)}</span>
            <span className="min-w-0 flex-1 leading-tight"><span className="block truncate text-[15px] font-semibold">{party.name}</span><span className="block truncate text-[13px] text-ink-soft">{party.sub || (party.kind === "staff" ? "Staff" : "No mobile number")}</span></span>
            {party.kind === "contact" && (
              <span className="shrink-0 text-right leading-tight">
                <span className="block text-[12.5px] text-ink-soft">{owed && owed.lt(-0.005) ? (receive ? "Advance held" : "Advance with them") : receive ? "Owes you" : "You owe"}</span>
                <span className={`block text-[16px] font-semibold tabular-nums ${owed && owed.gt(0.005) ? (receive ? "text-stop" : "text-accent") : ""}`}>{owed ? fmt(owed.abs(), sym) : "…"}</span>
              </span>
            )}
            <Button type="button" variant="secondary" className="!h-[32px] !px-2.5 !text-[13px]" onClick={() => { setParty(null); setText(""); setTouched(false); setError(null); }}>Change</Button>
          </div>
          {info && info.bills.length > 0 && (
            <div className="-mt-1 text-[13.5px] text-ink-soft">
              {info.bills.map((b) => <div key={b.id} className="flex justify-between py-0.5"><span><span className="font-medium text-ink">{b.docNo ?? `#${b.id}`}</span>, {fmtDate(b.date, tz)}</span><span className="tabular-nums">{fmt(b.due, sym)} not paid</span></div>)}
              {info.more > 0 && <div className="py-0.5">and {info.more} more</div>}
            </div>
          )}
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

          <div>
            <AmountField sym={sym} value={amountText} onChange={setAmount} label={receive ? "How much did they pay?" : "How much?"} autoFocus />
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
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-label="How it was paid">
                {visible.slice(0, 4).map((m) => <Choice key={m.id} on={method?.id === m.id} onClick={() => { setMethodId(m.id); setAccountId(""); }}><span className="truncate">{m.name}</span></Choice>)}
                {visible.length > 4 && (
                  <Select value={visible.slice(0, 4).some((m) => m.id === method?.id) ? "" : String(method?.id ?? "")} onChange={(e) => { if (e.target.value) { setMethodId(Number(e.target.value)); setAccountId(""); } }} aria-label="Another way" className="col-span-2 sm:col-span-4">
                    <option value="">Another way</option>
                    {visible.slice(4).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </Select>
                )}
              </div>
            )}
          </div>

          {effect && (
            <div className="flex items-start justify-between gap-3 rounded-lg bg-zebra px-3 py-2 text-[14px] text-ink-soft">
              <span>{effect}</span>
              {after && after.gt(0.005) && <b className="shrink-0 whitespace-nowrap text-ink">{receive ? "Still owes" : "You will owe"} {fmt(after, sym)}</b>}
            </div>
          )}

          <div className="border-t border-line-soft pt-2">
            <button type="button" onClick={() => setMore((v) => !v)} aria-expanded={more} className="flex w-full items-center justify-between gap-2 text-left text-[14px] font-semibold max-sm:min-h-11">
              <span>More options</span><Icon name="chevron" className={`h-4 w-4 shrink-0 text-ink-soft transition-transform ${more ? "rotate-180" : ""}`} />
            </button>
            {!more && <p className="truncate text-[12.5px] text-ink-soft">Today{locationName ? `, ${locationName}` : ""}, {receive ? "into" : "from"} {methodAccounts.find((a) => a.id === account)?.name ?? accounts.find((a) => a.id === account)?.name ?? "the usual account"}, reference number, note</p>}
            {more && (
              <div className="mt-2 grid gap-2">
                <div className="grid grid-cols-2 gap-2">
                  {methodAccounts.length > 0 && <Field label={receive ? "Into account" : "From account"}><Select value={String(account ?? "")} onChange={(e) => setAccountId(e.target.value)}>{methodAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>}
                  <Field label="Reference number"><Input value={referenceNo} onChange={(e) => setReferenceNo(e.target.value)} placeholder="UTR, cheque or slip no." /></Field>
                </div>
                <Field label="Note"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
                <p className="text-[12.5px] text-ink-soft">It is dated today. For another date, use <Link href={many} className="font-semibold text-accent hover:underline">Many payments at once</Link>.</p>
              </div>
            )}
          </div>

          {error && <Alert>{error}</Alert>}
          <Button type="button" variant="money" disabled={pending || amount.lte(0.005) || !method} onClick={save} className="!h-[52px] w-full !text-[17px]">
            {pending ? "Saving" : amount.gt(0.005) ? `Record payment, ${fmt(amount, sym)}` : "Record payment"}
          </Button>
        </Card>
      )}
  </>);
}

function AmountField({ sym, value, onChange, label, autoFocus }: { sym: string; value: string; onChange: (v: string) => void; label: string; autoFocus?: boolean }) {
  return (
    <label className="block">
      <span className="mb-2 block text-[15.5px] font-semibold">{label}</span>
      <span className="relative block">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[20px] font-medium text-ink-soft">{sym}</span>
        <Input value={value} onChange={(e) => onChange(e.target.value)} onFocus={(e) => e.currentTarget.select()} inputMode="decimal" placeholder="0.00" autoFocus={autoFocus} className="!h-[50px] !pl-9 !text-[24px] font-semibold tabular-nums" />
      </span>
    </label>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" onClick={onClick} aria-pressed={on} className={`h-[30px] rounded-full border px-3 text-[13.5px] font-medium tabular-nums max-sm:h-9 ${on ? "border-brand bg-brand text-white" : "border-line-soft bg-zebra text-ink hover:border-line"}`}>{children}</button>;
}
