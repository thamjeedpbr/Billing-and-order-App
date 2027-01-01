"use client";
import type { PaymentMethodOption } from "@/lib/payments/account-fit";
import { branchRepick, payChoices } from "@/lib/payments/branch-accounts";
import { MultiPayField, splitProblem, type SplitLine } from "@/components/payments/MultiPay";
import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { expenseFormAction, expenseUpdateFormAction } from "@/lib/services/expenses";
import { saveLedger } from "@/lib/services/accounts";
import { counterAddExpenseHead, setExpenseHeadFavourite } from "@/lib/services/counter-money";
import { AsyncSelect } from "@/components/ui/AsyncSelect";
import type { LookupOption } from "@/lib/lookups";
import { Alert, Button, Card, Choice, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideMore, SideSection } from "@/components/ui/EditorLayout";
import { useMinimisable } from "@/components/ui/useMinimisable";
import { readFields, writeFields } from "@/components/ui/formFields";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { useTimeZone } from "@/components/phone/CountryContext";
import { localDay } from "@/lib/dates";
import { SalaryDue } from "@/components/hrm/SalaryDue";
import { salaryHintFor, type SalaryHint } from "@/lib/services/expense-salary";

type Opt = { id: number; name: string };
/** A section heading: the four questions read as one list. */
const H = "mb-2 text-[15px] font-semibold text-ink";
type Method = Opt & { kind?: string; defaultAccountId?: number | null; branches?: PaymentMethodOption["branches"] };
/** Saved values when editing (for an asset, `expenseCategoryId` is its Fixed Assets ledger); the pickers get their labels resolved on the server. */
export type ExpenseInitial = { id: number; docNo: string | null; expenseCategoryId: number | null; locationId: number | null; docDate: string; amount: string; taxAmount: string; paidTotal: string;
  contact: LookupOption | null; forUser: LookupOption | null; referenceNo: string | null; notes: string | null };

/** Dock snapshot: controlled state plus the plain inputs read from the form by name (see formFields.ts). */
const PLAIN_FIELDS = ["locationId", "docDate", "referenceNo", "notes", "paymentRef"] as const;
export type ExpenseDockState = { amount: string; tax: string; payNow: boolean; categoryId: string; methodId: string; accountId: string; split?: SplitLine[] | null; contact: LookupOption | null; forUser: LookupOption | null; fields: Record<string, string> };

/** A kind of expense; `favourite` ones are the buttons, the rest sit under More kinds. */
type Kind = Opt & { favourite?: boolean };
type Props = { initial?: ExpenseInitial | null; /** Buying a shop asset: `categories` are the Fixed Assets ledgers, and `canAddKind` is account.chart.manage. */ asset?: boolean; categories: Kind[]; locations: Opt[]; methods: Method[]; accounts: Opt[]; defaultLocationId: number | null; sym: string; canPay: boolean; /** expense.categories.manage: the "New kind" button */ canAddKind?: boolean;
  /** Staff & HR on and allowed to pay salaries: picking a salary head shows Salary due (docs/32 H2). */
  salaryDue?: boolean;
  /** Drawn inside a quick window (shell/QuickWindows.tsx): no page frame; saving closes the window; it is told when something unsaved is on screen. */
  win?: { onDone: () => void; onCancel: () => void; onState: (s: { dirty: boolean; subtitle?: string }) => void } };

/**
 * Add / edit an expense (docs/mockups/simple-everyday.html, mock-up 4): what it was for (a button per kind), how much,
 * paid now or not yet. Who it went to is asked in plain view; date, location, tax and references sit under More options
 * with sensible values already in them.
 */
export function ExpenseForm(props: Props) {
  // "Save and add another" starts a blank form (a remount resets the fields and the action state)
  const [gen, setGen] = useState(0);
  return <ExpenseFormInner key={gen} {...props} onSavedNew={() => setGen((g) => g + 1)} />;
}

function ExpenseFormInner({ initial, asset = false, categories, locations, methods: allMethods, accounts: allAccounts, defaultLocationId, sym, canPay, canAddKind = false, salaryDue = false, onSavedNew, win }: Props & { onSavedNew: () => void }) {
  const editing = !!initial;
  const tz = useTimeZone();
  const [state, formAction, pending] = useActionState(editing ? expenseUpdateFormAction.bind(null, initial.id) : expenseFormAction, null);
  const router = useRouter();
  const back = editing ? `/expenses/${initial.id}` : "/expenses";
  const [saveAndNew, setSaveAndNew] = useState(false);
  useEffect(() => {
    if (!state?.ok) return;
    toast(`${asset ? "Asset" : "Expense"} ${state.data.docNo} ${editing ? "updated" : "saved"}`);
    if (!editing && saveAndNew) { onSavedNew(); router.refresh(); return; }
    if (win) { router.refresh(); win.onDone(); return; }
    router.push(back);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per save result
  }, [state]);
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);
  const fe = err?.fieldErrors ?? {};

  // ---- what was it for ----
  const [kinds, setKinds] = useState(categories);
  const [categoryId, setCategoryId] = useState(initial?.expenseCategoryId ? String(initial.expenseCategoryId) : "");
  const [newKind, setNewKind] = useState<string | null>(null); // null = not adding
  const [addingKind, setAddingKind] = useState(false);
  const addKind = async () => {
    const name = (newKind ?? "").trim();
    if (!name) return;
    setAddingKind(true);
    try {
      const r = asset ? await addAsset(name) : await counterAddExpenseHead({ name });
      if (!r.ok) return toast(r.error.message, "error");
      setKinds((k) => (k.some((x) => x.id === r.data.id) ? k.map((x) => (x.id === r.data.id ? { ...x, favourite: !asset } : x)) : [...k, { id: r.data.id, name: r.data.name, favourite: !asset }].sort((a, b) => a.name.localeCompare(b.name))));
      setCategoryId(String(r.data.id)); setNewKind(null);
    } catch { toast("Could not reach the server. Check the connection and try again.", "error"); }
    finally { setAddingKind(false); }
  };

  // the buttons are the favourite kinds (all of them while none is marked), plus the one picked; the rest are under More kinds
  const [moreOpen, setMoreOpen] = useState(false);
  const [arranging, setArranging] = useState(false); // "Change buttons": a tap moves a kind in or out of the buttons
  const anyFav = kinds.some((k) => k.favourite);
  const buttons = arranging ? kinds.filter((k) => k.favourite) : anyFav ? kinds.filter((k) => k.favourite || String(k.id) === categoryId) : kinds;
  const others = kinds.filter((k) => !buttons.includes(k));
  const toggleFavourite = async (k: Kind) => {
    const on = !k.favourite;
    const flip = (v: boolean) => setKinds((all) => all.map((x) => (x.id === k.id ? { ...x, favourite: v } : x)));
    flip(on);
    try {
      const r = await setExpenseHeadFavourite({ id: k.id, on });
      if (!r.ok) { flip(!on); toast(r.error.message, "error"); }
    } catch { flip(!on); toast("Could not reach the server. Check the connection and try again.", "error"); }
  };

  // ---- how much, and is it paid ----
  const [amount, setAmount] = useState(initial ? String(Number(initial.amount)) : "");
  const [tax, setTax] = useState(initial && Number(initial.taxAmount) ? String(Number(initial.taxAmount)) : "");
  const [payNow, setPayNow] = useState(canPay && !editing);
  const paid = Number(initial?.paidTotal ?? 0);
  const total = Number(amount || 0) + Number(tax || 0);
  // "Not paid yet" is the credit choice, so only the methods that move money are offered
  // a branch with its own payment accounts shows only its ways of paying
  const [locationId, setLocationId] = useState(String(initial?.locationId ?? defaultLocationId ?? locations[0]?.id ?? ""));
  const { methods, accounts } = payChoices(allMethods, allAccounts, Number(locationId) || null);
  const payMethods = methods.filter((m) => m.kind !== "credit");
  const [methodId, setMethodId] = useState(() => (payMethods[0] ? String(payMethods[0].id) : ""));
  const [accountId, setAccountId] = useState(() => (payMethods[0]?.defaultAccountId ? String(payMethods[0].defaultAccountId) : ""));
  const [split, setSplit] = useState<SplitLine[] | null>(null); // Multi-pay
  const pickMethod = (m: Method) => { setMethodId(String(m.id)); setAccountId(m.defaultAccountId ? String(m.defaultAccountId) : ""); };
  const pickLocation = (v: string) => {
    setLocationId(v);
    const next = branchRepick(payChoices(allMethods, allAccounts, Number(v) || null).methods.filter((m) => m.kind !== "credit"), methodId);
    if (!next) return;
    setMethodId(next.method ? String(next.method.id) : ""); setAccountId(next.accountId ? String(next.accountId) : ""); setSplit(null);
  };
  const topMethods = payMethods.slice(0, 3), restMethods = payMethods.slice(3);
  const methodName = payMethods.find((m) => String(m.id) === methodId)?.name ?? null;
  // the two pickers are controlled so the dock can bring their labels back
  const [contact, setContact] = useState<LookupOption | null>(initial?.contact ?? null);
  const [forUser, setForUser] = useState<LookupOption | null>(initial?.forUser ?? null);

  // The dock: controlled state is saved as is; plain inputs are read from the form by name and written back after the
  // restored state has rendered.
  const form = useRef<HTMLFormElement>(null);
  const pendingFields = useRef<Record<string, string> | null>(null);
  useEffect(() => { if (pendingFields.current) { writeFields(form.current, pendingFields.current); pendingFields.current = null; } });
  const kindName = kinds.find((c) => String(c.id) === categoryId)?.name ?? null;
  // a salary / wage head is always paid to a staff member: the picker lists staff only and fills in their salary
  const isSalary = !asset && !!kindName && /salar|wage/i.test(kindName);
  const [hint, setHint] = useState<(SalaryHint & { userId: number }) | null>(null);
  const pick = (c: Kind) => {
    setCategoryId(String(c.id)); setMoreOpen(false);
    // a staff member picked before the salary head: work out their salary now
    if (!asset && /salar|wage/i.test(c.name) && !isSalary && forUser && !editing) pickStaff(forUser);
  };
  const prefilled = useRef<string | null>(null);
  const pickStaff = (o: LookupOption | null) => {
    setForUser(o); setHint(null);
    if (!o || editing) return;
    const uid = Number(o.id);
    salaryHintFor(uid).then((h) => {
      setHint({ ...h, userId: uid });
      // fill the amount when it is empty or still what we filled in before
      if (h.amount && (!amount || amount === prefilled.current)) { const v = String(Number(h.amount)); setAmount(v); prefilled.current = v; }
    }, () => {});
  };
  const hintForPicked = hint && forUser && hint.userId === Number(forUser.id) ? hint : null;
  // the month is marked paid only when the amount is the salary worked out for it
  const salaryMonth = isSalary && hintForPicked?.month && hintForPicked.amount && Number(amount) === Number(hintForPicked.amount) ? hintForPicked.month : null;
  const min = useMinimisable<ExpenseDockState>({
    title: asset ? "Buy an asset" : "Expense", icon: "expense", off: !!win,
    subtitle: () => `${kindName ?? "Nothing picked yet"}, ${fmt(total, sym)}`,
    getState: () => ({ amount, tax, payNow, categoryId, methodId, accountId, split, contact, forUser, fields: readFields(form.current, PLAIN_FIELDS) }),
    applyState: (s) => {
      setAmount(s.amount); setTax(s.tax); setPayNow(s.payNow); setCategoryId(s.categoryId ?? ""); setMethodId(s.methodId ?? methodId); setAccountId(s.accountId ?? accountId); setSplit(s.split ?? null); setContact(s.contact); setForUser(s.forUser);
      if (s.fields.locationId) setLocationId(s.fields.locationId);
      writeFields(form.current, s.fields); pendingFields.current = s.fields;
    },
  });
  const canSave = !pending && total > 0 && !!categoryId && !(payNow && splitProblem(split, total, sym));
  const dirty = !!(amount || tax || categoryId || contact || forUser);
  const winState = win?.onState;
  const winLine = `${kindName ?? "Nothing picked yet"}, ${fmt(total, sym)}`;
  useEffect(() => { winState?.({ dirty, subtitle: winLine }); }, [winState, dirty, winLine]);
  const Shell = win ? WindowShell : EditorLayout;
  const moreBad = !!(fe.locationId || fe.docDate || (!asset && fe.taxAmount) || (!isSalary && fe.expenseForUserId));

  return (
    <form ref={form} action={formAction} data-hotkey-form className="contents">
      <input type="hidden" name={asset ? "assetLedgerId" : "expenseCategoryId"} value={categoryId} />
      {!editing && payNow && <input type="hidden" name="payNow" value="on" />}
      {!editing && payNow && <input type="hidden" name="paymentMethodId" value={methodId} />}
      {!editing && payNow && <input type="hidden" name="accountId" value={accountId} />}
      {!editing && payNow && split && <input type="hidden" name="paySplit" value={JSON.stringify(split)} />}
      {!editing && salaryMonth && <input type="hidden" name="salaryMonth" value={salaryMonth} />}
      <Shell backHref={back} title={editing ? `Edit ${asset ? "asset" : "expense"}${initial.docNo ? ` ${initial.docNo}` : ""}` : asset ? "Buy an asset" : "Add expense"} subtitle={editing ? undefined : asset ? "Things the shop keeps and uses: computer, furniture, vehicle" : "Salaries, travel, rent, food and more"} hints={[["Ctrl+S", "Save"], ["Esc", "Cancel"]]}
        onMinimise={min.minimise} restored={min.restored}
        side={<>
          <SideSection title={asset ? "Asset summary" : "Expense summary"}>
            <div className="flex items-center justify-between text-[14px]"><span className="text-ink-soft">For</span><span className="truncate pl-3 font-semibold">{kindName ?? "Not picked yet"}</span></div>
            {Number(tax || 0) > 0 && <div className="flex items-center justify-between text-[14px]"><span className="text-ink-soft">Tax on it</span><span className="font-semibold tabular-nums">{fmt(Number(tax), sym)}</span></div>}
            {!editing && payNow && methodName && <div className="flex items-center justify-between text-[14px]"><span className="text-ink-soft">Paid by</span><span className="font-semibold">{split ? "Multi-pay" : methodName}</span></div>}
            <div className="mt-1 rounded-[10px] border border-accent/25 bg-brand-soft px-4 py-3">
              <div className="text-[13px] text-ink-soft">{editing ? (asset ? "Total" : "Expense total") : payNow ? "Paid now" : "Not paid yet"}</div>
              <div className="text-[28px] font-semibold leading-tight tracking-tight tabular-nums text-brand">{fmt(total, sym)}</div>
              {editing && <div className="mt-1 text-[13px] text-ink-soft">{paid > 0 ? `${fmt(paid, sym)} already paid. The total can't go below that.` : "Not paid yet. Pay it from its page in Expenses."}</div>}
              {!editing && !payNow && <div className="mt-1 text-[13px] text-ink-soft">Pay it later from its page in Expenses.</div>}
            </div>
          </SideSection>
          <SideMore summary={[locations.find((l) => String(l.id) === locationId)?.name, asset ? "date, bill number, note" : "date, tax, bill number, note"].filter(Boolean).join(", ")} forceOpen={moreBad}
            defaultOpen={editing && !!(initial.referenceNo || initial.notes || initial.forUser || Number(initial.taxAmount))}>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Date" required error={fe.docDate}><Input type="date" name="docDate" defaultValue={initial?.docDate ?? localDay(new Date(), tz)} required /></Field>
              <Field label="Location" required error={fe.locationId}><Select name="locationId" value={locationId} onChange={(e) => pickLocation(e.target.value)} required>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {!asset && <Field label="Tax on it, if any" error={fe.taxAmount}><Input name="taxAmount" value={tax} onChange={(e) => setTax(e.target.value)} inputMode="decimal" className="text-right tabular-nums" /></Field>}
              <Field label="Bill number"><Input name="referenceNo" defaultValue={initial?.referenceNo ?? ""} /></Field>
            </div>
            {!isSalary && !asset && (
              <Field label="Was it for a staff member?" hint="Salary, advance or travel" error={fe.expenseForUserId}>
                <AsyncSelect source="users" name="expenseForUserId" value={forUser} onChange={setForUser} placeholder="Nobody" searchPlaceholder="Staff name" aria-label="Staff member it was for" />
              </Field>
            )}
            {!editing && payNow && !split && accounts.length > 0 && (
              <div className="grid grid-cols-2 gap-2">
                <Field label="Paid from"><Select value={accountId} onChange={(e) => setAccountId(e.target.value)} aria-label="Account it was paid from"><option value="">Usual account</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
                <Field label="Payment reference"><Input name="paymentRef" placeholder="UTR or cheque no." /></Field>
              </div>
            )}
            <Field label="Note"><Textarea name="notes" rows={2} placeholder="Anything to remember about it" defaultValue={initial?.notes ?? ""} /></Field>
          </SideMore>
        </>}
        footer={<div className="flex flex-col gap-2">
          <Button type="submit" variant="money" disabled={!canSave} hotkey="Ctrl+S" className="!h-[50px] w-full !text-[16px]" onClick={() => setSaveAndNew(false)}>
            {pending && !saveAndNew ? "Saving" : editing ? "Save changes" : total > 0 ? `Save ${asset ? "asset" : "expense"}, ${fmt(total, sym)}` : asset ? "Save asset" : "Save expense"}
          </Button>
          <div className={`grid gap-2 ${editing ? "grid-cols-1" : "grid-cols-2"}`}>
            {!editing && <Button type="submit" variant="secondary" disabled={!canSave} onClick={() => setSaveAndNew(true)}>{pending && saveAndNew ? "Saving" : "Save and add another"}</Button>}
            {win ? <Button type="button" variant="ghost" hotkey="Esc" onClick={win.onCancel}>Cancel</Button> : <LinkButton href={back} variant="ghost" hotkey="Esc" data-hotkey="cancel">Cancel</LinkButton>}
          </div>
          {!categoryId && total > 0 && <p className="text-center text-[12.5px] text-ink-soft">{asset ? "Pick what you bought to save." : "Pick what it was for to save."}</p>}
        </div>}>
        {err && <div className="mb-3 max-w-[720px]"><Alert>{err.message}</Alert></div>}
        <Card className={`flex flex-col gap-5 ${win ? "" : "max-w-[760px]"}`}>
          <section>
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <h3 className={`${H} !mb-0`}>{asset ? "What did you buy?" : "What was it for?"}</h3>
              {canAddKind && !asset && kinds.length > 0 && (
                <button type="button" onClick={() => { setArranging((a) => !a); setMoreOpen(true); }} className="text-[13px] font-medium text-accent hover:underline">
                  {arranging ? "Done" : "Change buttons"}
                </button>
              )}
            </div>
            {arranging && <p className="mb-2 text-[13px] text-ink-soft">Tap a kind to show it as a button (★) or move it under More kinds (☆).</p>}
            {(fe.assetLedgerId ?? fe.expenseCategoryId) && <p className="mb-1.5 text-[13px] text-stop">{(fe.assetLedgerId ?? fe.expenseCategoryId)!.join(", ")}</p>}
            {asset && <p className="mb-2 text-[13px] text-ink-soft">It is added to Fixed Assets on your balance sheet, not to costs. Goods you sell are entered in Purchases.</p>}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4" role="group" aria-label={asset ? "Kind of asset" : "Kind of expense"}>
              {buttons.map((c) => <KindChoice key={c.id} k={c} on={!arranging && categoryId === String(c.id)} arranging={arranging} onClick={() => (arranging ? void toggleFavourite(c) : pick(c))} />)}
              {!arranging && others.length > 0 && (
                <Choice on={moreOpen} onClick={() => setMoreOpen((o) => !o)} className="!h-auto min-h-10 py-1">More kinds ({others.length}) {moreOpen ? "▴" : "▾"}</Choice>
              )}
              {canAddKind && !arranging && newKind === null && (
                <button type="button" onClick={() => setNewKind("")} className="min-h-10 rounded-lg border border-dashed border-accent px-2 text-[14px] font-medium text-accent hover:bg-brand-soft max-sm:min-h-11">{asset ? "+ New asset type" : "+ New kind"}</button>
              )}
            </div>
            {(moreOpen || arranging) && others.length > 0 && (
              <div className="mt-2 rounded-lg border border-line-soft bg-[#f4f7fc] p-2">
                <p className="mb-1.5 px-0.5 text-[12.5px] font-medium text-ink-soft">More kinds</p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4" role="group" aria-label="More kinds of expense">
                  {others.map((c) => <KindChoice key={c.id} k={c} on={false} arranging={arranging} onClick={() => (arranging ? void toggleFavourite(c) : pick(c))} />)}
                </div>
              </div>
            )}
            {kinds.length === 0 && !canAddKind && <p className="mt-1 text-[13.5px] text-ink-soft">{asset ? "No asset types are set up yet. Ask the owner to add a ledger under Accounts, in the group Fixed Assets." : "No kinds of expense are set up yet. Ask the owner to add them under Settings, Expense categories."}</p>}
            {newKind !== null && (
              <div className="mt-2 flex gap-2">
                <Input value={newKind} onChange={(e) => setNewKind(e.target.value)} autoFocus placeholder={asset ? "Name it, for example Computers" : "Name it, for example Water"} aria-label={asset ? "Name of the new asset type" : "Name of the new kind of expense"}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addKind(); } else if (e.key === "Escape") { e.stopPropagation(); setNewKind(null); } }} />
                <Button type="button" variant="primary" disabled={addingKind || !newKind.trim()} onClick={() => void addKind()}>{addingKind ? "Adding" : "Add"}</Button>
                <Button type="button" variant="ghost" onClick={() => setNewKind(null)}>Cancel</Button>
              </div>
            )}
          </section>

          {salaryDue && !asset && !editing && kindName && /salar|wage/i.test(kindName) && (
            <section className="border-t border-line-soft pt-4">
              <h3 className={H}>Salary due</h3>
              <SalaryDue opts={{ methods: allMethods, accounts: allAccounts, locations, defaultLocationId, sym }} onPaid={() => { if (win) win.onDone(); }} />
              <p className="mt-2 text-[12.5px] text-ink-soft">Or type an amount below for a one-off — a bonus, a tip, travel.</p>
            </section>
          )}

          {/* the money: how much on the left, paid or not on the right, the same height */}
          <section className="grid gap-4 border-t border-line-soft pt-4 sm:grid-cols-2">
            <div>
              <h3 className={H}>{asset ? "Price before tax" : "How much?"}<span className="text-stop"> *</span></h3>
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[20px] font-medium text-ink-soft">{sym}</span>
                <Input name="amount" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" placeholder="0.00" aria-label="How much" aria-invalid={!!fe.amount}
                  className="!h-[50px] !pl-9 !text-[24px] font-semibold tabular-nums" />
              </div>
              {fe.amount && <p className="mt-1 text-[12.5px] text-stop">{fe.amount.join(", ")}</p>}
            </div>
            {!editing && (
              <div>
                <h3 className={H}>Is it paid?</h3>
                <div className="grid grid-cols-2 gap-2" role="group" aria-label="Is it paid">
                  <Choice on={payNow} disabled={!canPay} onClick={() => setPayNow(true)} title={canPay ? undefined : "You are not allowed to pay expenses"} className="!h-[50px] !text-[15px]">Paid now</Choice>
                  <Choice on={!payNow} onClick={() => setPayNow(false)} className="!h-[50px] !text-[15px]">Not paid yet</Choice>
                </div>
              </div>
            )}
          </section>

          {asset && (
            <section className="grid gap-x-4 sm:grid-cols-2">
              <div>
                <h3 className={H}>Tax you can claim back</h3>
                <Input name="taxAmount" value={tax} onChange={(e) => setTax(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" placeholder="0.00" aria-label="Tax you can claim back" aria-invalid={!!fe.taxAmount} className="!h-11 text-right !text-[16px] tabular-nums" />
                {fe.taxAmount && <p className="mt-1 text-[12.5px] text-stop">{fe.taxAmount.join(", ")}</p>}
              </div>
              <p className="self-end pb-1 text-[12.5px] text-ink-soft max-sm:pt-1">The GST or VAT on the bill. It goes to your tax return as input tax. If you can&apos;t claim it, leave this empty and put the full bill amount as the price.</p>
            </section>
          )}

          {!editing && payNow && payMethods.length > 0 && (
            <section>
              <h3 className={H}>How was it paid?</h3>
              {!split && <div className={`mb-2 grid gap-2 ${restMethods.length ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3"}`} role="group" aria-label="How it was paid">
                {topMethods.map((m) => <Choice key={m.id} on={methodId === String(m.id)} onClick={() => pickMethod(m)} className="!h-10"><span className="truncate">{m.name}</span></Choice>)}
                {restMethods.length > 0 && (
                  <Select value={topMethods.some((m) => String(m.id) === methodId) ? "" : methodId} onChange={(e) => { const m = restMethods.find((x) => String(x.id) === e.target.value); if (m) pickMethod(m); }} aria-label="Another way it was paid"
                    className={`!h-10 ${restMethods.some((m) => String(m.id) === methodId) ? "!border-accent !bg-brand-soft font-medium !text-accent-2" : ""}`}>
                    <option value="">Another way…</option>
                    {restMethods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </Select>
                )}
              </div>}
              <MultiPayField split={split} total={total.toFixed(2)} sym={sym} methods={payMethods} accounts={accounts} paying
                onSplit={(l, sum) => { setSplit(l); if (l && total <= 0) setAmount(sum.replace(/\.00$/, "")); }} />
              {fe.paymentMethodId && <p className="mt-1 text-[13px] text-stop">{fe.paymentMethodId.join(", ")}</p>}
            </section>
          )}

          {isSalary ? (
            <section className="grid gap-x-4 border-t border-line-soft pt-4 sm:grid-cols-2">
              <div>
                <h3 className={H}>{!editing && !payNow ? "Which staff member is it owed to?" : "Which staff member was it paid to?"}</h3>
                <AsyncSelect source="users" name="expenseForUserId" value={forUser} onChange={pickStaff} placeholder="Pick the staff member" searchPlaceholder="Staff name or mobile" aria-label="Staff member it was paid to" />
                {fe.expenseForUserId && <p className="mt-1 text-[12.5px] text-stop">{fe.expenseForUserId.join(", ")}</p>}
              </div>
              <p className="self-end pb-2.5 text-[12.5px] text-ink-soft max-sm:pt-1">
                {hintForPicked ? <>{hintForPicked.label}{hintForPicked.amount ? <> — <b className="text-ink tabular-nums">{fmt(Number(hintForPicked.amount), sym)}</b></> : null}{salaryMonth ? ". Saving marks the month as paid." : ""}</>
                  : "Staff only. Their salary is filled in when you pick them."}
              </p>
            </section>
          ) : (
          <section className="grid gap-x-4 border-t border-line-soft pt-4 sm:grid-cols-2">
            <div>
              <h3 className={H}>{!editing && !payNow ? "Who is it owed to?" : asset ? "Who did you buy it from?" : "Who was it paid to?"}</h3>
              <AsyncSelect source="contacts" params={{ kind: "any" }} name="contactId" value={contact} onChange={setContact} placeholder="Nobody in particular" searchPlaceholder="Name or mobile number" aria-label="Who it was paid to" />
              {fe.contactId && <p className="mt-1 text-[12.5px] text-stop">{fe.contactId.join(", ")}</p>}
            </div>
            <p className="self-end pb-2.5 text-[12.5px] text-ink-soft max-sm:pt-1">{asset ? "Optional. The shop or person on the bill." : "Optional. A supplier or person, so it shows on their account."}</p>
          </section>
          )}
        </Card>
      </Shell>
    </form>
  );
}

/** A new kind of asset is a ledger under Fixed Assets on the chart of accounts. */
async function addAsset(name: string) {
  const r = await saveLedger({ id: null, name, groupKey: "fixed_assets", openingBalance: 0, openingDc: "dr", note: null });
  return r.ok ? { ok: true as const, data: { id: r.data.id, name } } : r;
}

/** The same form in a quick window: the form on the left, the summary, More options and Save on the right (one column on phones). */
function WindowShell({ side, footer, children }: Parameters<typeof EditorLayout>[0]) {
  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
      <div className="min-w-0">{children}</div>
      <aside className="overflow-hidden rounded-lg border border-line bg-white lg:sticky lg:top-16">
        {side}
        <footer className="border-t border-line p-3">{footer}</footer>
      </aside>
    </div>
  );
}

/** One kind of expense as a button; while arranging, its star says whether it is a button (★) or under More kinds (☆). */
function KindChoice({ k, on, arranging, onClick }: { k: Kind; on: boolean; arranging: boolean; onClick: () => void }) {
  return (
    <Choice on={on} onClick={onClick} title={arranging ? (k.favourite ? "Move under More kinds" : "Show as a button") : undefined}
      className="!h-auto min-h-10 !whitespace-normal py-1 text-center leading-tight">
      {arranging && <span aria-hidden className={k.favourite ? "text-accent" : "text-ink-soft"}>{k.favourite ? "★" : "☆"}</span>}
      {k.name}
    </Choice>
  );
}
