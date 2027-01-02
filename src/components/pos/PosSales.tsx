"use client";
import { isOldVersion, OLD_VERSION } from "@/lib/old-version";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { fmt } from "@/components/documents/money";
import { FixPaymentModal } from "@/components/payments/FixPayment";
import { SalePaySheet } from "@/components/sales/SaleActions";
import { toast } from "@/components/ui/toast";
import { useTimeZone } from "@/components/phone/CountryContext";
import { dayStartNote } from "@/lib/dates";
import { fmtDate, fmtTime } from "@/lib/format";
import { useT } from "@/lib/i18n";
import type { posSale, posSales } from "@/lib/services/pos-sales";
import { posSaleDetail, posSalesPage } from "@/lib/services/pos-sales-actions";
import { printAgain, useCounterPrinter } from "./receipt-print";

type List = Awaited<ReturnType<typeof posSales>>;
type Detail = Awaited<ReturnType<typeof posSale>>;
type Range = "today" | "yesterday" | "dates" | "all";
type PayFilter = "all" | "paid" | "due";
const qty = (s: string) => String(Number(s));

/**
 * SALES on the POS, Simple (a tab, `big`) and Classic (a sheet): the counter's bills, latest first, and the one tapped
 * beside them with Pay (a bill still due), Print again, Change payment, Edit and Return, each only for those allowed (docs/43 §3.4).
 */
export function PosSales({ sym, locationId, big = false, startDue = false, payBlocked = null }: { sym: string; locationId: number; big?: boolean;
  /** Opened from ORDERS › Bills still to pay */ startDue?: boolean;
  /** Why no money can be taken now (register closed, practice mode) */ payBlocked?: string | null }) {
  const t = useT(), tz = useTimeZone(), router = useRouter(), printer = useCounterPrinter();
  const [range, setRange] = useState<Range>(startDue ? "all" : "today"), [from, setFrom] = useState(""), [to, setTo] = useState("");
  const [pay, setPay] = useState<PayFilter>(startDue ? "due" : "all"), [payId, setPayId] = useState<number | null>(null); // the bill whose money is being taken
  const [typed, setTyped] = useState(""), [q, setQ] = useState(""), [methodId, setMethodId] = useState<number | null>(null);
  const [list, setList] = useState<List | null>(null), [error, setError] = useState<string | null>(null), [loading, setLoading] = useState(true);
  const [openId, setOpenId] = useState<number | null>(null), [sale, setSale] = useState<Detail | null>(null);
  const [fix, setFix] = useState<Detail["payments"][number]["fix"]>(null);
  const [methods, setMethods] = useState<Detail["methods"]>([]);
  const [turn, setTurn] = useState(0); // reloads the list after a change
  const seq = useRef(0), seqSale = useRef(0);

  useEffect(() => { const h = setTimeout(() => setQ(typed.trim()), 300); return () => clearTimeout(h); }, [typed]);
  useEffect(() => {
    if (range === "dates" && !from) return;
    const n = ++seq.current;
    void posSalesPage({ locationId, range, pay, from: from || null, to: to || from || null, q, methodId }).then((r) => {
      if (n !== seq.current) return;
      if (r.ok) { setList(r.data); setError(null); } else setError(r.error.message);
    }, (e) => { if (n === seq.current) setError(t(isOldVersion(e) ? OLD_VERSION : "Could not reach the server. Check the connection and try again.")); }).finally(() => { if (n === seq.current) setLoading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `t` changes only with the language
  }, [locationId, range, pay, from, to, q, methodId, turn]);

  const open = (id: number) => {
    const n = ++seqSale.current;
    setOpenId(id); setSale(null);
    void posSaleDetail({ id }).then((r) => {
      if (n !== seqSale.current) return;
      if (r.ok) { setSale(r.data); setMethods(r.data.methods.filter((m) => m.kind !== "credit")); } else { setError(r.error.message); setOpenId(null); setPayId(null); }
    }, (e) => { if (n === seqSale.current) { setError(t(isOldVersion(e) ? OLD_VERSION : "Could not reach the server. Check the connection and try again.")); setOpenId(null); setPayId(null); } });
  };
  const more = async () => {
    const last = list?.rows.at(-1); if (!last || loading) return;
    const n = seq.current; setLoading(true);
    const r = await posSalesPage({ locationId, range, pay, from: from || null, to: to || from || null, q, methodId, before: { at: last.at, id: last.id } }).catch(() => null);
    if (n !== seq.current) return; // the filters changed meanwhile: these rows belong to the old list
    setLoading(false);
    if (r?.ok) setList((l) => (l ? { ...l, rows: [...l.rows, ...r.data.rows], more: r.data.more } : r.data));
  };
  const change = (f: () => void) => { f(); setLoading(true); };
  /** What is due can be from any day, so Due looks at all of them until a day is picked. */
  const filter = (p: PayFilter) => change(() => { setPay(p); if (p === "due") setRange("all"); else if (range === "all") setRange("today"); });
  const takeMoney = (id: number) => { if (payBlocked) return toast(payBlocked, "info"); setPayId(id); if (openId !== id || !sale) open(id); };
  /** To a screen with "Back to POS" on it (AppShell) */
  const go = (href: string) => { try { sessionStorage.setItem("pos_return", "1"); } catch {} router.push(href); };

  const h = big ? "h-12 text-[16px]" : "h-9 text-[14px]";
  const chip = (on: boolean) => `${h} shrink-0 rounded-lg border px-3 font-semibold active:translate-y-px ${on ? "border-brand bg-brand text-white" : "border-line bg-white text-ink"}`;
  const act = `${big ? "h-14 text-[17px]" : "h-10 text-[14px]"} rounded-xl border px-3 font-semibold active:translate-y-px`;
  const stamp = (at: string) => (range === "dates" || range === "all" ? `${fmtDate(at, tz)}, ${fmtTime(at, tz)}` : fmtTime(at, tz));

  return (
    <section className={`flex min-h-0 flex-1 flex-col ${big ? "" : "h-[72vh]"}`}>
      <div className={`flex flex-wrap items-center gap-2 border-b border-line bg-white ${big ? "p-3" : "pb-3"}`}>
        <button type="button" className={chip(range === "today")} onClick={() => change(() => setRange("today"))}>{t("Today")}</button>
        <button type="button" className={chip(range === "yesterday")} onClick={() => change(() => setRange("yesterday"))}>{t("Yesterday")}</button>
        <button type="button" className={chip(range === "dates")} onClick={() => change(() => { setRange("dates"); if (!from && list) { setFrom(list.from); setTo(list.to); } })}>{t("Dates")}</button>
        {pay === "due" && <button type="button" className={chip(range === "all")} onClick={() => change(() => setRange("all"))}>{t("All days")}</button>}
        {range === "dates" && (<>
          <input type="date" aria-label={t("From")} value={from} onChange={(e) => change(() => setFrom(e.target.value))} className={`${h} rounded-lg border border-line bg-white px-2`} />
          <input type="date" aria-label={t("To")} value={to} onChange={(e) => change(() => setTo(e.target.value))} className={`${h} rounded-lg border border-line bg-white px-2`} />
        </>)}
        <div role="group" aria-label={t("Payment")} className={`flex shrink-0 overflow-hidden rounded-lg border border-line ${h}`}>
          {([["all", "All"], ["paid", "Paid"], ["due", "Due"]] as const).map(([v, l]) => (
            <button key={v} type="button" aria-pressed={pay === v} onClick={() => filter(v)} className={`px-3.5 font-semibold ${v !== "all" ? "border-l border-line" : ""} ${pay === v ? "bg-brand text-white" : "bg-white text-ink"}`}>{t(l)}</button>
          ))}
        </div>
        <input type="search" value={typed} onChange={(e) => { setTyped(e.target.value); setLoading(true); }} placeholder={t("Bill no., token or customer")} aria-label={t("Bill no., token or customer")} className={`${h} min-w-[180px] flex-1 rounded-lg border border-line bg-white px-3`} />
        {methods.length > 0 && (
          <select value={methodId ?? ""} onChange={(e) => change(() => setMethodId(Number(e.target.value) || null))} aria-label={t("Paid by")} className={`${h} rounded-lg border border-line bg-white px-2`}>
            <option value="">{t("All ways of paying")}</option>
            {methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        )}
      </div>
      {error && <p role="alert" className="m-3 rounded-lg bg-stop-soft p-3 text-[15px] font-semibold text-stop">{error}</p>}
      <div className="flex min-h-0 flex-1">
        <div className={`min-w-0 flex-1 overflow-auto ${openId ? "max-md:hidden" : ""}`}>
          <div className={`flex justify-between gap-2 px-3 py-2 text-ink-soft ${big ? "text-[15px]" : "text-[13px]"}`}>
            <span>{list?.count != null ? (list.count === 1 ? t("1 bill") : t("{n} bills", { n: list.count })) : ""}{list?.dayStart ? ` · ${dayStartNote(list.dayStart)}` : ""}</span>
            <b className="tabular-nums text-ink">{pay === "due" ? (list?.due != null ? t("Due {amount}", { amount: fmt(list.due, sym) }) : "") : list?.total != null ? fmt(list.total, sym) : ""}</b>
          </div>
          <ul className={`divide-y divide-line-soft border-t border-line-soft ${loading ? "opacity-60" : ""}`}>
            {list?.rows.map((r) => (
              <li key={r.id} className={`flex items-center ${openId === r.id ? "bg-brand-soft" : ""}`}>
                <button type="button" onClick={() => open(r.id)} aria-pressed={openId === r.id} className={`flex min-w-0 flex-1 items-center gap-3 px-3 text-left active:bg-brand-soft ${big ? "min-h-[68px] py-2" : "py-2"} ${openId === r.id ? "bg-brand-soft" : "hover:bg-zebra"}`}>
                  <span className={`shrink-0 tabular-nums text-ink-soft ${range === "dates" || range === "all" ? "w-[104px]" : "w-[72px]"} ${big ? "text-[14px]" : "text-[13px]"}`}>{stamp(r.at)}</span>
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate font-semibold ${big ? "text-[16px]" : "text-[14px]"}`}>{r.docNo}{r.tokenNo ? ` · ${t("Token")} ${r.tokenNo}` : ""}{r.customer ? ` · ${r.customer}` : ""}</span>
                    <span className="block truncate text-[13px] text-ink-soft">{r.items}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <b className={`block tabular-nums ${big ? "text-[17px]" : "text-[14px]"}`}>{fmt(r.total, sym)}</b>
                    <span className={`block text-[13px] ${Number(r.total) - Number(r.paid) > 0.005 ? "font-semibold text-stop" : "text-ink-soft"}`}>{r.returned ? t("Returned") : Number(r.total) - Number(r.paid) > 0.005 ? t("Due {amount}", { amount: fmt(Number(r.total) - Number(r.paid), sym) }) : r.methods}</span>
                  </span>
                </button>
                {list.canPay && Number(r.total) - Number(r.paid) > 0.005 && (
                  <button type="button" onClick={() => takeMoney(r.id)} aria-label={`${t("Pay")} ${r.docNo ?? ""}`} className={`mr-3 shrink-0 rounded-xl bg-accent px-4 font-bold text-white active:translate-y-px ${big ? "h-12 text-[17px]" : "h-9 text-[14px]"}`}>{t("Pay")}</button>
                )}
              </li>
            ))}
          </ul>
          {list && !list.rows.length && !loading && <p className="py-12 text-center text-[16px] text-ink-soft">{pay === "due" ? t("Nothing is due here") : t("No bills here")}</p>}
          {!list && !error && <p className="py-12 text-center text-[16px] text-ink-soft">{t("Loading…")}</p>}
          {list?.more && <div className="p-3 text-center"><button type="button" disabled={loading} onClick={() => void more()} className={`${act} border-line bg-white`}>{t("Show more")}</button></div>}
        </div>
        {openId && (
          <aside className="flex w-full flex-col overflow-auto border-l border-line bg-zebra p-4 md:w-[360px] md:shrink-0">
            <div className="mb-3 flex items-start justify-between gap-2">
              <div><b className="block text-[19px]">{sale?.docNo ?? "…"}</b>
                {sale && <span className="text-[14px] text-ink-soft">{sale.tokenNo ? `${t("Token")} ${sale.tokenNo} · ` : ""}{fmtDate(sale.at, tz)}, {fmtTime(sale.at, tz)}{sale.by ? ` · ${sale.by}` : ""}</span>}
              </div>
              <button type="button" aria-label={t("Close")} onClick={() => { seqSale.current++; setOpenId(null); setSale(null); }} className="grid h-10 w-10 shrink-0 place-items-center rounded-lg text-[20px] text-ink-soft hover:bg-white">✕</button>
            </div>
            {!sale ? <p className="text-[15px] text-ink-soft">{t("Loading…")}</p> : (<>
              {sale.customer && <p className="mb-2 text-[15px] font-semibold">{sale.customer}</p>}
              <ul className="divide-y divide-line-soft rounded-xl border border-line-soft bg-white px-3">
                {sale.lines.map((l) => <li key={l.id} className="flex justify-between gap-2 py-2 text-[15px]"><span className="min-w-0">{l.name}<span className="block text-[13px] text-ink-soft">{qty(l.qty)} {l.unit} × {fmt(l.price, sym)}{l.off ? ` · ${t("Discount")} −${fmt(l.off, sym)}` : ""}</span></span><span className="tabular-nums">{fmt(l.total, sym)}</span></li>)}
                {Number(sale.discount) > 0 && <li className="flex justify-between py-2 text-[15px]"><span>{t("Discount")}</span><span className="tabular-nums">−{fmt(sale.discount, sym)}</span></li>}
                <li className="flex justify-between py-2 text-[17px] font-bold"><span>{t("Total")}</span><span className="tabular-nums">{fmt(sale.total, sym)}</span></li>
              </ul>
              <ul className="my-3 grid gap-1.5">
                {sale.payments.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-2 text-[15px]">
                    <span className="min-w-0">{p.refund ? t("Refunded: {method}", { method: p.method }) : t("Paid by {method}", { method: p.method })} <b className="tabular-nums">{fmt(p.amount, sym)}</b>{p.account ? <span className="block text-[13px] text-ink-soft">{p.account}</span> : null}</span>
                    {p.fix && <button type="button" onClick={() => setFix(p.fix)} className="min-h-10 shrink-0 rounded-lg border border-accent bg-white px-3 text-[14px] font-semibold text-accent active:bg-brand-soft">{t("Change payment")}</button>}
                  </li>
                ))}
                {Number(sale.total) - Number(sale.paid) > 0.005 && <li className="text-[15px] font-semibold text-stop">{t("Still to pay {amount}", { amount: fmt(Number(sale.total) - Number(sale.paid), sym) })}</li>}
                {sale.returns.map((r) => <li key={r.id} className="text-[14px] text-ink-soft">{t("Return")} {r.docNo} · {fmt(r.total, sym)}</li>)}
              </ul>
              <div className="grid gap-2">
                {sale.canPay && <button type="button" onClick={() => takeMoney(sale.id)} className={`${act} border-accent bg-accent text-white`}>{t("Pay")} {fmt(Number(sale.total) - Number(sale.paid), sym)}</button>}
                {sale.canPrint && <button type="button" onClick={() => printAgain(sale.id, printer)} className={`${act} ${sale.canPay ? "border-accent bg-white text-accent" : "border-accent bg-accent text-white"}`}>{t("Print again")}</button>}
                {sale.canEdit && <button type="button" onClick={() => go(`/sales/${sale.id}/edit`)} className={`${act} border-line bg-white`}>{t("Edit")}</button>}
                {sale.canReturn && <button type="button" onClick={() => go(`/sales/${sale.id}/return`)} className={`${act} border-line bg-white text-stop`}>{t("Return / refund")}</button>}
                <button type="button" onClick={() => go(`/sales/${sale.id}`)} className="py-2 text-[14px] font-semibold text-accent">{t("Open the full bill")}</button>
              </div>
            </>)}
          </aside>
        )}
      </div>
      {payId != null && sale?.id === payId && sale.canPay && (
        <SalePaySheet simple={big} id={sale.id} docNo={sale.docNo} due={Number(sale.total) - Number(sale.paid)} methods={sale.methods} accounts={sale.accounts} customer={sale.payer} sym={sym}
          onClose={() => setPayId(null)} onDone={() => { setPayId(null); setTurn((n) => n + 1); open(sale.id); router.refresh(); }} />
      )}
      {fix && sale && <FixPaymentModal top fix={fix} type="sale" methods={sale.methods} accounts={sale.accounts} sym={sym} onClose={() => setFix(null)} onSaved={() => { setTurn((n) => n + 1); open(sale.id); }} />}
    </section>
  );
}
