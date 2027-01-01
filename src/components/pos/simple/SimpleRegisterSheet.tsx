"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cashInHand, openRegister, closeRegister, registerReportFor } from "@/lib/services/register";
import type { RegisterReport } from "@/lib/services/register-report";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { useT } from "@/lib/i18n";
import { Sheet } from "../Sheet";
import { displayTimeZone } from "@/lib/format";

const NOTES = [500, 200, 100, 50, 20, 10, 5, 2, 1];
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "00", "0", "⌫"] as const;

function Keypad({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const t = useT();
  const key = (k: string) => onChange(k === "⌫" ? value.slice(0, -1) : value === "0" ? k : /\.\d{2}$/.test(value) ? value : (value + k).replace(/^0+(?=\d)/, ""));
  return (
    <div className="grid grid-cols-6 gap-1.5">
      {KEYS.map((k) => (
        <button key={k} type="button" onClick={() => key(k)} aria-label={k === "⌫" ? t("Delete") : k} className="h-12 rounded-xl border border-line bg-white text-[20px] font-semibold tabular-nums active:bg-brand-soft">{k}</button>
      ))}
    </div>
  );
}

/** Both POS screens: open the cash register with the cash in the drawer, typed or taken from the Cash in hand account. */
export function SimpleOpenRegister({ locationId, sym, onClose }: { locationId: number; sym: string; onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  const [amount, setAmount] = useState("");
  const [pending, start] = useTransition();
  const [hand, setHand] = useState<{ account: string | null; balance: string } | null>(null);
  useEffect(() => { void cashInHand({ locationId }).then((r) => { if (r.ok) setHand(r.data); }, () => undefined); }, [locationId]);
  return (
    <Sheet title={t("Open the cash register")} onClose={onClose} width="w-[520px]" zIndex="z-[160]">
      <p className="mb-3 text-[16px] text-ink-soft">{t("Count the cash in the drawer before the first sale and type it here.")}</p>
      <div className="mb-3 flex items-center justify-between rounded-2xl bg-zebra px-5 py-4">
        <span className="text-[16px] font-semibold">{t("Cash in the drawer")}</span>
        <span className="text-[34px] font-black tabular-nums">{fmt(Number(amount || 0).toFixed(2), sym)}</span>
      </div>
      {hand?.account && Number(hand.balance) >= 0 && (
        <button type="button" onClick={() => setAmount(String(Number(hand.balance)))} className="mb-3 flex min-h-14 w-full items-center justify-between gap-3 rounded-xl border-2 border-accent bg-white px-4 text-left text-[16px] font-semibold text-accent active:bg-brand-soft">
          <span>{t("Use the balance of {account}", { account: hand.account })}</span><b className="tabular-nums">{fmt(hand.balance, sym)}</b>
        </button>
      )}
      <Keypad value={amount} onChange={setAmount} />
      <button
        type="button"
        disabled={pending}
        onClick={() => start(async () => {
          const r = await openRegister({ locationId, openingAmount: Number(amount || 0) });
          if (!r.ok) return toast(r.error.message, "error");
          toast(t("Register opened"));
          onClose();
          router.refresh();
        })}
        className="mt-4 h-[72px] w-full rounded-2xl bg-accent text-[22px] font-black text-white shadow-lg active:scale-[.98] disabled:opacity-40"
      >
        {pending ? t("Saving…") : t("✓ OPEN THE REGISTER")}
      </button>
      <button type="button" onClick={onClose} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("← Back")}</button>
    </Sheet>
  );
}

/** Simple POS: close the register by counting notes (+ / −) or typing the total; shows expected, counted and the difference. */
export function SimpleCloseRegister({ register, sym, onClose, onClosed }: { register: { id: number; opening: string; cash: string; sales: number }; sym: string; onClose: () => void;
  /** Closed: the parent shows the day report (this sheet goes away when the page refreshes without a register). */
  onClosed?: (registerId: number) => void }) {
  const t = useT();
  const router = useRouter();
  const [den, setDen] = useState<Record<number, number>>({});
  const [manual, setManual] = useState<string | null>(null); // null = counting notes
  const [pending, start] = useTransition();
  const [confirm, setConfirm] = useState(false);
  const [report, setReport] = useState(false); // today's report so far, before closing
  const expected = Number(register.opening) + Number(register.cash);
  const counted = manual != null ? Number(manual || 0) : NOTES.reduce((a, n) => a + n * (den[n] ?? 0), 0);
  const diff = Math.round((counted - expected) * 100) / 100;
  const bump = (n: number, d: number) => setDen((x) => ({ ...x, [n]: Math.max(0, (x[n] ?? 0) + d) }));

  return (
    <Sheet title={t("Close the cash register")} onClose={onClose} width="w-[600px]" zIndex="z-[160]">
      <div className="mb-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-2xl bg-zebra px-2 py-3"><div className="text-[13px] font-semibold uppercase text-ink-soft">{t("Should be")}</div><div className="text-[22px] font-black tabular-nums">{fmt(expected.toFixed(2), sym)}</div></div>
        <div className="rounded-2xl bg-zebra px-2 py-3"><div className="text-[13px] font-semibold uppercase text-ink-soft">{t("Counted")}</div><div className="text-[22px] font-black tabular-nums">{fmt(counted.toFixed(2), sym)}</div></div>
        <div className={`rounded-2xl px-2 py-3 ${Math.abs(diff) < 0.005 ? "bg-brand-soft text-accent-2" : diff < 0 ? "bg-stop-soft text-stop" : "bg-zebra text-ink"}`}>
          <div className="text-[13px] font-semibold uppercase">{Math.abs(diff) < 0.005 ? t("Matches") : diff < 0 ? t("Short") : t("Extra")}</div>
          <div className="text-[22px] font-black tabular-nums">{fmt(Math.abs(diff).toFixed(2), sym)}</div>
        </div>
      </div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="text-[14px] text-ink-soft">{t("{n} bills on this register · opened with {opening}", { n: register.sales, opening: fmt(register.opening, sym) })}</p>
        <button type="button" onClick={() => setReport(true)} className="h-10 shrink-0 rounded-full bg-brand-soft px-4 text-[15px] font-semibold text-brand-2 active:scale-95">📄 {t("Today's report")}</button>
      </div>
      {report && <SimpleRegisterReport registerId={register.id} sym={sym} onClose={() => setReport(false)} />}

      {manual == null ? (
        <>
          <div className="grid grid-cols-3 gap-2">
            {NOTES.map((n) => (
              <div key={n} className="flex items-center justify-between rounded-xl border border-line bg-white px-2 py-1.5">
                <span className="w-14 text-[16px] font-bold tabular-nums">{sym}{n}</span>
                <button type="button" onClick={() => bump(n, -1)} aria-label={`${t("Less")} ${sym}${n}`} className="h-11 w-11 rounded-lg bg-zebra text-[22px] font-bold active:scale-95">−</button>
                <span className="w-8 text-center text-[18px] font-black tabular-nums">{den[n] ?? 0}</span>
                <button type="button" onClick={() => bump(n, 1)} aria-label={`${t("More")} ${sym}${n}`} className="h-11 w-11 rounded-lg bg-brand-soft text-[22px] font-bold text-brand-2 active:scale-95">+</button>
              </div>
            ))}
          </div>
          <button type="button" onClick={() => setManual("")} className="mt-2 h-11 w-full rounded-xl text-[15px] font-semibold text-ink-soft ring-1 ring-line active:bg-zebra">{t("…or type the counted total")}</button>
        </>
      ) : (
        <>
          <Keypad value={manual} onChange={setManual} />
          <button type="button" onClick={() => setManual(null)} className="mt-2 h-11 w-full rounded-xl text-[15px] font-semibold text-ink-soft ring-1 ring-line active:bg-zebra">{t("…or count the notes")}</button>
        </>
      )}

      {!confirm ? (
        <button type="button" disabled={pending || counted <= 0 && expected > 0} onClick={() => setConfirm(true)} className="mt-4 h-[72px] w-full rounded-2xl bg-brand text-[22px] font-black text-white shadow-lg active:scale-[.98] disabled:opacity-40">
          {t("✕ CLOSE THE REGISTER")}
        </button>
      ) : (
        <div className="mt-4 grid grid-cols-2 gap-3">
          <button type="button" onClick={() => setConfirm(false)} className="h-16 rounded-2xl bg-accent text-[18px] font-black text-white active:scale-[.98]">{t("✓ Keep it open")}</button>
          <button
            type="button"
            disabled={pending}
            onClick={() => start(async () => {
              const r = await closeRegister({ id: register.id, closingAmount: counted, note: null, denominations: manual != null ? null : Object.fromEntries(Object.entries(den).filter(([, v]) => v > 0)) });
              if (!r.ok) return toast(r.error.message, "error");
              toast(t("Register closed"));
              if (onClosed) onClosed(register.id); else onClose();
              router.refresh();
            })}
            className="h-16 rounded-2xl bg-stop text-[18px] font-black text-white active:scale-[.98] disabled:opacity-40"
          >
            {pending ? t("Saving…") : t("✕ Yes, close it")}
          </button>
        </div>
      )}
      <button type="button" onClick={onClose} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("← Back")}</button>
    </Sheet>
  );
}

/** One section of the day report (money received, expenses…) with its rows and total; nothing when empty. */
function ReportBlock({ title, rows, sym }: { title: string; rows: Array<{ label: string; sub?: string | null; amount: string }>; sym: string }) {
  if (rows.length === 0) return null;
  const m = (v: string | number) => fmt(Number(v).toFixed(2), sym);
  return (
    <div className="rounded-2xl bg-white px-4 py-3 ring-1 ring-line">
      <div className="mb-1 flex items-center justify-between text-[15px] font-bold"><span>{title}</span><span className="tabular-nums">{m(rows.reduce((a, x) => a + Number(x.amount), 0))}</span></div>
      {rows.map((x, i) => (
        <div key={i} className="flex items-start justify-between gap-3 border-t border-line/60 py-1.5 text-[15px]">
          <span className="min-w-0"><span className="block truncate">{x.label}</span>{x.sub && <span className="block truncate text-[13px] text-ink-soft">{x.sub}</span>}</span>
          <span className="shrink-0 tabular-nums">{m(x.amount)}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * The day report of a register (register-report.ts) in big type: sales, how it was paid, money in and out, expenses,
 * the drawer. "Print" sends the 80 mm version (/print/register/[id]) to the receipt printer.
 */
export function SimpleRegisterReport({ registerId, sym, onClose }: { registerId: number; sym: string; onClose: () => void }) {
  const t = useT();
  const [rep, setRep] = useState<RegisterReport | null | undefined>(undefined);
  const [items, setItems] = useState(false);
  useEffect(() => {
    let live = true;
    registerReportFor(registerId).then((r) => { if (live) setRep(r); }).catch(() => { if (live) setRep(null); });
    return () => { live = false; };
  }, [registerId]);
  const m = (v: string | number) => fmt(Number(v).toFixed(2), sym);
  const sum = (rows: Array<{ amount: string }>) => rows.reduce((a, x) => a + Number(x.amount), 0);
  const print = () => window.open(`/print/register/${registerId}`, "_blank", "width=420,height=700");
  const diff = rep?.cash.diff != null ? Number(rep.cash.diff) : null;

  return (
    <Sheet title={t("Day report")} onClose={onClose} width="w-[600px]" zIndex="z-[170]">
      {rep === undefined && <div className="py-10 text-center text-[16px] text-ink-soft">{t("Loading…")}</div>}
      {rep === null && <div className="py-10 text-center text-[16px] text-ink-soft">{t("Could not load the report")}</div>}
      {rep && (
        <div className="grid max-h-[62vh] gap-2 overflow-auto pb-1">
          <p className="px-1 text-[14px] text-ink-soft">{rep.cashier} · {rep.location} · {new Date(rep.openedAt).toLocaleString(undefined, { timeZone: displayTimeZone() })}{rep.closedAt ? ` → ${new Date(rep.closedAt).toLocaleTimeString(undefined, { timeZone: displayTimeZone() })}` : ""}</p>
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-2xl bg-brand-soft px-4 py-3"><div className="text-[13px] font-semibold uppercase text-brand-2">{t("Sales")}</div><div className="text-[26px] font-black tabular-nums">{m(rep.sales.total)}</div><div className="text-[14px] text-ink-soft">{t("{n} bills", { n: rep.sales.bills })}</div></div>
            <div className="rounded-2xl bg-zebra px-4 py-3"><div className="text-[13px] font-semibold uppercase text-ink-soft">{t("Expenses")}</div><div className="text-[26px] font-black tabular-nums">{m(sum(rep.expenses))}</div><div className="text-[14px] text-ink-soft">{t("{n} entries", { n: rep.expenses.length })}</div></div>
          </div>
          {(Number(rep.sales.discount) > 0.005 || rep.sales.cancelled > 0) && (
            <p className="px-1 text-[14px] text-ink-soft">
              {Number(rep.sales.discount) > 0.005 && t("Discount given {amount}", { amount: m(rep.sales.discount) })}
              {Number(rep.sales.discount) > 0.005 && rep.sales.cancelled > 0 && " · "}
              {rep.sales.cancelled > 0 && t("{n} cancelled bills ({amount})", { n: rep.sales.cancelled, amount: m(rep.sales.cancelledTotal) })}
            </p>
          )}
          {rep.byMethod.length > 0 && (
            <div className="rounded-2xl bg-white px-4 py-3 ring-1 ring-line">
              <div className="mb-1 text-[15px] font-bold">{t("By payment method")}</div>
              {rep.byMethod.map((x) => (
                <div key={x.method} className="flex items-center justify-between border-t border-line/60 py-1.5 text-[15px]">
                  <span>{t(x.method)}</span>
                  <span className="tabular-nums">{m(x.received)}{Number(x.paidOut) > 0.005 && <span className="ml-2 text-[13px] text-stop">−{m(x.paidOut)}</span>}</span>
                </div>
              ))}
            </div>
          )}
          <ReportBlock sym={sym} title={t("Money received")} rows={rep.received.map((x) => ({ label: x.who, sub: [x.what, t(x.method)].filter(Boolean).join(" · "), amount: x.amount }))} />
          <ReportBlock sym={sym} title={t("Expenses")} rows={rep.expenses.map((x) => ({ label: x.head, sub: [x.note, t(x.method)].filter(Boolean).join(" · "), amount: x.amount }))} />
          <ReportBlock sym={sym} title={t("Money paid out")} rows={rep.paidOut.map((x) => ({ label: x.who, sub: [x.what, t(x.method)].filter(Boolean).join(" · "), amount: x.amount }))} />
          <ReportBlock sym={sym} title={t("Refunds")} rows={rep.refunds.map((x) => ({ label: x.who, sub: [x.what, t(x.method)].filter(Boolean).join(" · "), amount: x.amount }))} />
          <div className="rounded-2xl bg-white px-4 py-3 ring-1 ring-line">
            <div className="mb-1 text-[15px] font-bold">{t("Cash in the drawer")}</div>
            <div className="flex justify-between border-t border-line/60 py-1.5 text-[15px]"><span>{t("Opening cash")}</span><span className="tabular-nums">{m(rep.cash.opening)}</span></div>
            <div className="flex justify-between border-t border-line/60 py-1.5 text-[15px]"><span>{t("Cash in − out")}</span><span className="tabular-nums">{Number(rep.cash.net) < 0 ? "−" : ""}{m(Math.abs(Number(rep.cash.net)))}</span></div>
            <div className="flex justify-between border-t border-line/60 py-1.5 text-[16px] font-bold"><span>{t("Should be")}</span><span className="tabular-nums">{m(rep.cash.expected)}</span></div>
            {rep.cash.counted != null && <div className="flex justify-between border-t border-line/60 py-1.5 text-[15px]"><span>{t("Counted")}</span><span className="tabular-nums">{m(rep.cash.counted)}</span></div>}
            {diff != null && (
              <div className={`flex justify-between border-t border-line/60 py-1.5 text-[16px] font-bold ${Math.abs(diff) < 0.005 ? "text-accent-2" : diff < 0 ? "text-stop" : ""}`}>
                <span>{Math.abs(diff) < 0.005 ? t("Matches") : diff < 0 ? t("Short") : t("Extra")}</span><span className="tabular-nums">{m(Math.abs(diff))}</span>
              </div>
            )}
          </div>
          {rep.items.length > 0 && (
            <div className="rounded-2xl bg-white px-4 py-3 ring-1 ring-line">
              <button type="button" onClick={() => setItems((v) => !v)} className="flex w-full items-center justify-between text-[15px] font-bold">
                <span>{t("Items sold")} ({rep.items.length})</span><span className="text-brand">{items ? t("Hide") : t("Show")}</span>
              </button>
              {items && rep.items.map((x, i) => (
                <div key={i} className="flex items-center justify-between gap-3 border-t border-line/60 py-1.5 text-[15px]">
                  <span className="min-w-0 truncate">{x.name}</span>
                  <span className="shrink-0 tabular-nums"><span className="mr-3 text-ink-soft">{Number(x.qty)}{x.unit ? ` ${x.unit}` : ""}</span>{m(x.amount)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button type="button" disabled={!rep} onClick={print} className="h-14 rounded-2xl bg-white text-[17px] font-semibold ring-1 ring-line active:bg-zebra disabled:opacity-40">🖨 {t("Print")}</button>
        <button type="button" onClick={onClose} className="h-14 rounded-2xl bg-brand text-[17px] font-bold text-white active:scale-[.98]">{t("Done")}</button>
      </div>
    </Sheet>
  );
}
