"use client";
import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import { counterAddExpenseHead, counterExpenseHeads, counterPayment } from "@/lib/services/counter-money";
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
 */
export function SimpleExpenseSheet({ sym, locationId, methods, accounts, canAddHead = false, onClose }: {
  sym: string;
  locationId: number;
  methods: PaymentMethodOption[];
  accounts: PaymentAccountOption[];
  /** "+ New" tile — expense.categories.manage. */
  canAddHead?: boolean;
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
  const [done, setDone] = useState<{ docNo: string; amount: string; name: string } | null>(null);
  const [pending, start] = useTransition();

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

  const save = () => {
    if (!head) return toast(t("Pick what it was for"), "error");
    if (amount.lte(0.005)) return toast(t("Enter the amount"), "error");
    if (!method) return toast(t("Pick how"), "error");
    start(async () => {
      const r = await counterPayment({ direction: "out", partyKind: "expense", partyId: head.id, staffMode: null, amount: amount.toFixed(2), paymentMethodId: method.id, accountId: accountFor(method), locationId, note: note.trim() || null });
      if (!r.ok) return toast(r.error.message, "error");
      setDone({ docNo: r.data.docNo, amount: r.data.total, name: head.name });
      router.refresh();
      load();
    });
  };

  const again = () => { setDone(null); setHead(null); setText(""); setNote(""); setQ(""); };

  if (done) {
    return (
      <Sheet title={title} onClose={onClose} width="w-[520px]" zIndex="z-[160]">
        <div className="py-4 text-center">
          <div className="mx-auto mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-accent text-[34px] text-white">✓</div>
          <div className="text-[22px] font-bold">{t("Spent {amount}", { amount: fmt(done.amount, sym) })}</div>
          <div className="mt-1 text-[16px] text-ink-soft">{t("on {name}", { name: done.name })} · {done.docNo}</div>
          {today !== null && <div className="mt-3 text-[15px] text-ink-soft">{t("Spent today: {amount}", { amount: fmt(today, sym) })}</div>}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={again} className="h-14 rounded-2xl bg-white text-[17px] font-semibold ring-1 ring-line active:bg-zebra">{t("Add another")}</button>
          <button type="button" onClick={onClose} className="h-14 rounded-2xl bg-brand text-[17px] font-bold text-white active:scale-[.98]">{t("Done")}</button>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet title={title} onClose={onClose} width="w-[560px]" zIndex="z-[160]">
      {!head && adding ? (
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
              <button key={h.id} type="button" onClick={() => setHead(h)} className="flex min-h-[64px] items-center justify-center rounded-2xl bg-white px-3 text-center text-[17px] font-semibold ring-1 ring-line active:bg-brand-soft">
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
          <div className="mb-1 text-[14px] font-semibold text-ink-soft">{t("How")}</div>
          <div className="mb-4 grid grid-cols-3 gap-2">
            {ordered.map((m) => (
              <button key={m.id} type="button" onClick={() => setMethodId(m.id)} className={`h-14 rounded-2xl text-[17px] font-bold transition active:scale-95 ${methodId === m.id ? "bg-brand text-white shadow" : "bg-white text-ink ring-1 ring-line"}`}>
                {ICON[m.kind] ?? "💰"} {t(m.name)}
              </button>
            ))}
          </div>
          <button type="button" disabled={pending} onClick={save} className="h-[68px] w-full rounded-2xl bg-accent text-[21px] font-black text-white shadow-lg active:scale-[.98] disabled:opacity-40">
            {pending ? t("Saving…") : t("✓ PAY {amount}", { amount: fmt(amount.toFixed(2), sym) })}
          </button>
        </>
      )}
      <button type="button" onClick={onClose} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("← Back")}</button>
    </Sheet>
  );
}
