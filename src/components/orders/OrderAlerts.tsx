"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { fmt } from "@/components/documents/money";
import { desktop } from "@/lib/desktop";
import { appPushMovedAction } from "@/app/(app)/settings/order-alerts/device/actions";
import { useCoalesced, useLiveUpdates } from "@/lib/live-client";
import type { LiveChannel } from "@/lib/live";
import { PAY_WORDS, ringing, type AlertOrder, type OrderPoll, type RingMode, type RingSound } from "@/lib/order-alerts";
import { buzz, canRing, playRing, RING_EVERY_MS, stopRing, testAlert, TEST_EVENT, unlockRing, useRingPrefs } from "@/lib/order-ring";
import { poll } from "@/lib/poll";
import { reviewOrders } from "@/lib/services/order-actions";
import { useOrderRules } from "./OrderRules";
import { kindLabel, span } from "./PhoneOrderCard";
import { BTN, MAIN, PLAIN, STOP, useOrderSteps, type StepOrder } from "./useOrderSteps";

/**
 * The new-order alert (docs/modules/sales-orders.md §Order alerts), over every page of the app: the whole screen on a
 * phone, a pop-up on tablets and computers. It listens to the shop's live topics — Supabase on the website, the shop
 * PC's own stream on its Wi-Fi — with a poll behind them, and rings until somebody reviews the order on any device.
 * It never takes the keyboard: a bill being typed or scanned underneath goes on.
 */
export type AlertConfig = { /** minutes an order waits before this person hears it; null = never */ after: number | null; ring: RingMode; sound: RingSound };
type Shared = { waiting: number; orders: AlertOrder[]; ready: OrderPoll["ready"]; loaded: boolean; skew: number; reload: () => void; drop: (ids: number[]) => void; alerts: boolean };
const Ctx = createContext<Shared>({ waiting: 0, orders: [], ready: [], loaded: false, skew: 0, reload: () => {}, drop: () => {}, alerts: false });

function Topic({ topic, onChange }: { topic: LiveChannel; onChange: () => void }) { useLiveUpdates(topic, onChange); return null; }

export function OrderAlertsProvider({ topics, alerts, children }: { topics: LiveChannel[]; alerts: boolean; children: React.ReactNode }) {
  const [data, setData] = useState<Pick<Shared, "waiting" | "orders" | "ready" | "loaded" | "skew">>({ waiting: 0, orders: [], ready: [], loaded: false, skew: 0 });
  const load = useCoalesced(async () => {
    const r = await poll<OrderPoll>("new-orders").catch(() => null);
    if (r) setData({ waiting: r.waiting, orders: r.orders, ready: r.ready, loaded: true, skew: r.now - Date.now() });
  });
  const on = topics.length > 0;
  useEffect(() => { if (on) void load(); }, [on, load]);
  // the Android app: Firebase sometimes gives a tablet a new address, and messages must follow it
  useEffect(() => {
    const p = on ? desktop()?.androidPush : undefined;
    if (!p) return;
    void (async () => {
      const { address, kept } = await p.state();
      if (!address || !kept || address === kept) return;
      const r = await appPushMovedAction({ from: kept, to: address });
      if (r.ok) await p.keep(r.data.moved ? address : null);
    })().catch(() => {});
  }, [on]);
  const drop = useCallback((ids: number[]) => setData((d) => ({ ...d, orders: d.orders.filter((o) => !ids.includes(o.id)) })), []);
  const value = useMemo(() => ({ ...data, reload: () => void load(), drop, alerts }), [data, load, drop, alerts]);
  return <Ctx.Provider value={value}>{topics.map((t) => <Topic key={t.topic} topic={t} onChange={() => void load()} />)}{children}</Ctx.Provider>;
}

/** How many orders wait to be accepted, in red, on the Orders tab and in the menus. */
export function NewOrdersBadge({ className = "ml-1.5" }: { className?: string }) {
  const { waiting: n } = useContext(Ctx);
  return n ? <span aria-label={`${n} new order${n === 1 ? "" : "s"}`} className={`inline-grid h-[18px] min-w-[18px] place-items-center rounded-full bg-stop px-1 text-[11px] font-bold leading-none text-white ${className}`}>{n > 99 ? "99+" : n}</span> : null;
}

/** The New tab with nothing in it. */
export function NoNewOrders() {
  const { alerts } = useContext(Ctx); const prefs = useRingPrefs();
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
      <b className="text-[18px] font-semibold">No new orders</b>
      <p className="text-[14px] text-ink-soft">{!alerts ? "Orders waiting to be accepted show here." : prefs.on ? "This device rings when one arrives." : "The ring is off on this device."}</p>
      {alerts && <div className="flex w-full max-w-[340px] gap-2">
        <button type="button" onClick={testAlert} className={`${BTN} ${PLAIN}`}>Test the ring</button>
        <Link href="/settings/order-alerts/device" className={`${BTN} ${PLAIN}`}>Ring settings</Link>
      </div>}
    </div>
  );
}

const HEARD = "order-heard", QUIET = "order-quiet-until";
const read = <T,>(k: string, d: T): T => { try { return (JSON.parse(localStorage.getItem(k) ?? "null") as T) ?? d; } catch { return d; } };
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };
const TEST: AlertOrder = { id: -1, docNo: "TEST", sale: false, online: true, toAccept: true, auto: false, orderType: "delivery", customer: "Test order", guest: false, total: "594", payment: "cod", paidOnline: false, table: null, place: "Nothing was ordered", notes: null, items: ["This is how a new order looks and sounds"], createdAt: new Date(0).toISOString() };

export function OrderAlert({ config }: { config: AlertConfig }) {
  const { orders, ready, loaded, skew, reload, drop } = useContext(Ctx);
  const { sym, can } = useOrderRules(); const prefs = useRingPrefs();
  const router = useRouter(), path = usePathname();
  const [now, setNow] = useState(() => Date.now());
  const [heard, setHeard] = useState<Record<string, number>>({});
  const [quiet, setQuiet] = useState(0);
  const [test, setTest] = useState<number | null>(null);
  const [blocked, setBlocked] = useState(false);
  const steps = useOrderSteps((o) => { drop([o.id]); reload(); });

  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  useEffect(() => { const t = setTimeout(() => { setHeard(read(HEARD, {})); setQuiet(read(QUIET, 0)); }, 0); return () => clearTimeout(t); }, []);
  useEffect(() => {
    const on = () => { setQuiet(0); setTest(Date.now()); void unlockRing().then((ok) => setBlocked(!ok)); };
    window.addEventListener(TEST_EVENT, on); return () => window.removeEventListener(TEST_EVENT, on);
  }, []);

  // ---- what alerts this person now (the owner may hear an order only once nobody answered it) ----
  const age = (o: AlertOrder) => (o.id === TEST.id ? now - (test ?? now) : now + skew - new Date(o.createdAt).getTime());
  const live = config.after === null ? [] : orders.filter((o) => age(o) >= config.after! * 60_000);
  const mine = prefs.on || test ? [...(test ? [TEST] : []), ...(prefs.on ? live : [])] : [];
  const fresh = mine.filter((o) => heard[o.id] === undefined && o.id > 0).map((o) => o.id).join();
  useEffect(() => {
    if (!fresh) return;
    const t = setTimeout(() => setHeard(() => {
      const at = Date.now(), was = read<Record<string, number>>(HEARD, {}); // another tab may have written meanwhile
      const next = Object.fromEntries([...Object.entries(was).filter(([, v]) => at - v < 86_400_000), ...fresh.split(",").filter((id) => was[id] === undefined).map((id) => [id, at] as const)]);
      write(HEARD, next); return next;
    }), 0);
    return () => clearTimeout(t);
  }, [fresh]);
  const loud = mine.filter((o) => ringing(o, config.ring, o.id === TEST.id ? test! : heard[o.id] ?? now, now));
  const silenced = quiet > now;
  const paused = steps.sheetOpen || steps.busy !== null;
  const ring = loud.length > 0 && !silenced && !paused;

  // ---- sound ----
  useEffect(() => {
    if (!ring) return;
    const go = () => { playRing(config.sound, prefs.volume); if (prefs.vibrate) buzz(); };
    go();
    const t = setInterval(go, RING_EVERY_MS);
    return () => { clearInterval(t); stopRing(); };
  }, [ring, config.sound, prefs.volume, prefs.vibrate, blocked]);
  useEffect(() => {
    if (config.after === null || !prefs.on) return;
    let gone = false;
    const check = () => void unlockRing().then((ok) => { if (!gone) setBlocked(!ok); });
    // the first tap or key anywhere lets the page make sound; wait a moment so the strip doesn't move what is being tapped
    const wake = () => { void unlockRing(); setTimeout(() => { if (!gone) setBlocked(!canRing()); }, 500); };
    const t = setTimeout(check, 1500);
    window.addEventListener("pointerdown", wake); window.addEventListener("keydown", wake); document.addEventListener("visibilitychange", check);
    return () => { gone = true; clearTimeout(t); window.removeEventListener("pointerdown", wake); window.removeEventListener("keydown", wake); document.removeEventListener("visibilitychange", check); };
  }, [config.after, prefs.on]);
  // the Windows / Mac app: a notification too, once per order, when its window is minimised or behind another
  const noted = useRef(new Set<number>());
  useEffect(() => {
    if (!ring) { noted.current.delete(TEST.id); return; }
    const unseen = loud.filter((o) => !noted.current.has(o.id)), o = unseen[0];
    if (!o) return;
    unseen.forEach((x) => noted.current.add(x.id));
    void desktop()?.orderAlert?.({ title: unseen.length > 1 ? `${unseen.length} new orders` : "New order", body: [o.table, o.customer ?? "Walk-in", fmt(o.total, sym)].filter(Boolean).join(" · ") }).catch(() => {});
  });
  // one chime when an order becomes ready; the POS has its own
  const known = useRef<Set<number> | null>(null);
  useEffect(() => {
    if (!loaded) return;
    const was = known.current; known.current = new Set(ready.map((r) => r.id));
    if (was && prefs.on && prefs.ready && config.after !== null && !path.startsWith("/pos") && ready.some((r) => !was.has(r.id)) && !ring) playRing("ready", prefs.volume);
  }, [ready, loaded, prefs, config.after, path, ring]);

  // ---- answers ----
  const hush = () => { const until = Date.now() + 60_000; stopRing(); if (test) { setTest(null); if (mine.length === 1) return; } setQuiet(until); write(QUIET, until); };
  const review = (list: AlertOrder[]) => {
    stopRing(); setTest(null);
    const real = list.filter((o) => o.id > 0); const ids = real.map((o) => o.id);
    if (!ids.length) return;
    drop(ids); void reviewOrders({ ids }).then(reload, reload);
    router.push(real.length === 1 ? (real[0]!.sale ? `/sales/${ids[0]}` : `/sales/orders/${ids[0]}`) : real.some((o) => o.toAccept) ? "/sales/orders?status=new" : "/sales/orders?status=preparing");
  };
  const seen = (o: AlertOrder) => { stopRing(); drop([o.id]); void reviewOrders({ ids: [o.id] }).then(reload, reload); };
  const step = (o: AlertOrder): StepOrder => ({ id: o.id, docNo: o.docNo, token: null, customer: o.customer, total: o.total, paidOnline: o.paidOnline });

  if (paused) return steps.sheets;
  if (!mine.length || !ring) return (<>
    {steps.sheets}
    {mine.length > 0
      ? <Strip title={mine.length === 1 ? "1 order waiting" : `${mine.length} orders waiting`} sub={silenced ? `Rings again in ${Math.max(1, Math.ceil((quiet - now) / 1000))} seconds` : [mine[0]!.table, mine[0]!.customer ?? "Walk-in"].filter(Boolean).join(" · ")} action="Review" onAction={() => review(mine)} />
      : blocked && prefs.on && config.after !== null ? <Strip red title="This device can't ring" sub="The browser keeps the order sound off until you tap" action="Turn on" onAction={() => void unlockRing().then((ok) => { setBlocked(!ok); if (ok) playRing("ready", prefs.volume); })} /> : null}
  </>);

  const one = loud.length === 1 ? loud[0]! : null, oldest = Math.max(...loud.map(age));
  const waiting = oldest < 5_000 ? "a moment" : oldest < 60_000 ? `${Math.round(oldest / 1000)} seconds` : oldest < 3_600_000 ? `${Math.floor(oldest / 60_000)} minute${oldest < 120_000 ? "" : "s"}` : span(oldest);
  const title = one ? (one.auto ? "New order accepted" : "New order") : `${loud.length} new orders`;
  const kind = (o: AlertOrder) => (o.table ? null : o.online && o.orderType === "takeaway" ? "Pickup" : kindLabel(o.orderType));
  const pay = (o: AlertOrder) => (o.paidOnline ? (o.test ? "Test payment, no real money" : "Paid online") : o.payment ? PAY_WORDS[o.payment] ?? "Not paid" : null);
  const tested = one?.id === TEST.id;
  return (
    <div role="alertdialog" aria-label={title} className="fixed inset-0 z-[180] flex flex-col bg-brand text-white sm:items-center sm:justify-center sm:bg-title/50 sm:text-ink">
      <div className="flex min-h-0 flex-1 flex-col sm:max-h-[90dvh] sm:w-[520px] sm:max-w-[94vw] sm:flex-none sm:rounded-2xl sm:bg-white sm:p-5 sm:shadow-2xl">
        <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 pt-[max(2.5rem,env(safe-area-inset-top))] text-center sm:p-0">
          <div className="flex flex-col items-center sm:w-full sm:flex-row sm:gap-3.5 sm:text-left">
            <span className="order-bell mb-6 grid h-[88px] w-[88px] shrink-0 place-items-center rounded-full bg-white text-brand sm:mb-0 sm:h-14 sm:w-14 sm:bg-accent sm:text-white">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="h-11 w-11 sm:h-7 sm:w-7" aria-hidden><path d="M14.857 17.082a23.848 23.848 0 0 0 5.454-1.31A8.967 8.967 0 0 1 18 9.75V9A6 6 0 0 0 6 9v.75a8.967 8.967 0 0 1-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 0 1-5.714 0m5.714 0a3 3 0 1 1-5.714 0" /></svg>
            </span>
            <div><h2 className="text-[27px] font-bold leading-tight sm:text-[21px]">{title}</h2>
              <p className="mt-0.5 text-[15px] opacity-85 sm:text-ink-soft">{one ? [one.table && one.online ? "From the table" : one.online ? "Online" : "From staff", `waiting ${waiting}`].join(" · ") : `Oldest waiting ${waiting}`}</p></div>
          </div>
          <div className="mt-5 w-full rounded-2xl bg-white px-3.5 py-3 text-left text-ink sm:mt-4 sm:border sm:border-line">
            {one ? (<>
              {one.table && <p className="mb-1 border-b border-line-soft pb-2 text-[38px] font-bold leading-tight text-accent [overflow-wrap:anywhere]">{one.table}</p>}
              <div className="flex items-start gap-3"><div className="min-w-0 flex-1"><b className="block truncate text-[17px] font-semibold">{one.customer || "Walk-in"}</b><span className="text-[13.5px] text-ink-soft">{[one.docNo, kind(one), one.place, one.guest ? "guest" : null].filter(Boolean).join(" · ")}</span></div>
                <div className="text-right"><b className="block text-[18px] font-bold tabular-nums">{fmt(one.total, sym)}</b><span className="text-[13px] text-ink-soft">{pay(one)}</span></div></div>
              <ul className="mt-2 max-h-[30dvh] overflow-y-auto text-[15px]">{one.items.map((t, i) => <li key={i} className="py-0.5">{t}</li>)}</ul>
              {one.notes && <p className="mt-2 rounded-lg bg-brand-soft px-2.5 py-2 text-[14px] text-brand"><b>Note:</b> {one.notes}</p>}
            </>) : loud.map((o) => (
              <div key={o.id} className="flex items-start gap-3 border-b border-line-soft py-2 last:border-0"><div className="min-w-0 flex-1">{o.table && <b className="block text-[22px] font-bold leading-tight text-accent [overflow-wrap:anywhere]">{o.table}</b>}<b className="block truncate text-[16px] font-semibold">{o.customer || "Walk-in"}</b><span className="text-[13.5px] text-ink-soft">{[kind(o), `${o.items.length} item${o.items.length === 1 ? "" : "s"}`, o.paidOnline ? (o.test ? "test payment, no real money" : "paid online") : null, o.guest ? "guest" : null].filter(Boolean).join(" · ")}</span></div><b className="tabular-nums">{fmt(o.total, sym)}</b></div>
            ))}
          </div>
          {blocked && <button type="button" onClick={() => void unlockRing().then((ok) => setBlocked(!ok))} className="mt-3 w-full rounded-xl bg-stop px-3 py-2.5 text-[14.5px] font-semibold text-white">The sound is blocked. Tap to turn it on</button>}
        </div>
        <div className="flex shrink-0 flex-col gap-2.5 px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-3.5 sm:px-0 sm:pb-0">
          <button type="button" onClick={() => (tested ? hush() : review(loud))} className={`${BTN} ${MAIN} !h-14 !flex-none text-[17px] sm:!h-12`}>{tested ? "It works, stop the test" : one ? "Review order" : "Review orders"}</button>
          {one && !tested && (one.toAccept && (can.accept || can.reject)
            ? <div className="flex gap-2">{can.reject && <button type="button" onClick={() => steps.reject(step(one))} className={`${BTN} ${STOP}`}>Reject</button>}{can.accept && <button type="button" onClick={() => void steps.accept(step(one))} className={`${BTN} ${PLAIN}`}>Accept</button>}</div>
            : <button type="button" onClick={() => seen(one)} className={`${BTN} ${PLAIN} !flex-none`}>OK, I have seen it</button>)}
          {!tested && <button type="button" onClick={hush} className="h-11 text-[15px] font-semibold sm:text-ink-soft">Silence for 1 minute</button>}
        </div>
      </div>
    </div>
  );
}

function Strip({ title, sub, action, onAction, red }: { title: string; sub: string; action: string; onAction: () => void; red?: boolean }) {
  return (
    <div role="status" className={`relative z-20 flex shrink-0 items-center gap-2.5 px-3.5 py-2 text-white ${red ? "bg-stop" : "bg-accent"}`}>
      <div className="min-w-0 flex-1 leading-tight"><b className="block truncate text-[15px] font-semibold">{title}</b><span className="block text-[13px] tabular-nums">{sub}</span></div>
      <button type="button" onClick={onAction} className="h-11 shrink-0 rounded-[10px] bg-white px-4 text-[14.5px] font-semibold text-ink sm:h-9">{action}</button>
    </div>
  );
}

/** Does the signed-in person get order alerts at all? */
export const useAlertsHere = () => useContext(Ctx).alerts;
