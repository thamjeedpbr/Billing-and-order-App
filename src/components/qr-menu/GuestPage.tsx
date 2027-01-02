"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useRouter } from "next/navigation";
import { CART_KEPT_MS, readyIn, type GuestOrder, type QrPayment } from "@/lib/qr-menu/order";
import { colorVars, INSTALL_QUIET_MS, pricedMenu, TABLE_REMEMBERED_MS, type GuestMenuData } from "@/lib/qr-menu/rules";
import type { Me } from "@/lib/qr-menu/me";
import type { OrderAsk } from "@/lib/services/qr-menu-public";
import type { PayOptions } from "@/lib/store/pay";
import { AccountPanel } from "./GuestAccount";
import { GuestMenu, Sheet } from "./GuestMenu";
import { CartPanel, OrderPanel, stateWords, type PlaceError, type Who } from "./GuestOrder";
import { loadCheckout, openCheckout } from "./checkout";
import { randomId, readPhone as read, useCart, writePhone as write } from "./useCart";
import { useOrders, wakeSound } from "./useOrders";
import { usePush } from "./usePush";
import { isInstalled, isIos } from "@/lib/browser-push";

/** Chrome's own install question, kept until our button is pressed (caught early by the page's small script). */
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
declare global { interface Window { __qmInstall?: InstallEvent | null } }
type Answer<T = { order: GuestOrder; pay?: PayOptions; payError?: string; signedIn?: true }> = ({ ok: true } & T) | { ok: false; message: string; field?: "name" | "phone"; reload?: boolean };
const post = async <T = { order: GuestOrder; pay?: PayOptions; payError?: string; signedIn?: true }>(url: string, body: unknown, lost = "No answer from the shop. Check your internet and try again. It won't be ordered twice."): Promise<Answer<T>> => {
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    return (await r.json()) as Answer<T>;
  } catch { return { ok: false, message: lost }; }
};
const keepWho = (k: string, who: Who) => write(k, { ...who, at: Date.now() });
/** This phone's own id at the shop: made here, meaning nothing anywhere else. */
const deviceId = (k: string) => { const had = read<string>(k); if (typeof had === "string" && /^[0-9a-f]{32}$/.test(had)) return had; const id = randomId(); write(k, id); return id; };

/**
 * docs/41 §3a, §6 — the public page around the menu: remembers the scanned table for 4 hours (the installed menu opens
 * without one), takes the order and follows it, signs the guest in with a name and number (§6a), and offers to install.
 */
export function GuestPage({ menu: given, table, link, token, businessId, install, order: shopAsks, me: signed, tz }: { menu: GuestMenuData; table: string | null; /** a shared link, not a table: its name is the shop's own business */ link: boolean; token: string; businessId: number; install: boolean; order: OrderAsk | null; /** signed in on this browser */ me: Me | null; tz: string }) {
  const router = useRouter();
  const [at, setAt] = useState<{ name: string; token: string; link: boolean } | null>(table ? { name: table, token, link } : null);
  const [useGroup, setUseGroup] = useState(true), menu = useMemo(() => pricedMenu(given, useGroup), [given, useGroup]);
  // an order from a link is picked up: the shop needs to know by whom
  const ask = useMemo(() => (shopAsks && at?.link ? { ...shopAsks, name: "must" as const, phone: "must" as const } : shopAsks), [shopAsks, at?.link]);
  const seat = at && !at.link ? at.name : null, canSignIn = !!shopAsks && shopAsks.phone !== "off";
  const [how, setHow] = useState<"ask" | "ios" | null>(null);
  const [sheet, setSheet] = useState(false);
  const [view, setView] = useState<"menu" | "cart" | "me" | { order: string }>("menu");
  const [typed, setWho] = useState<Who>({ name: "", phone: "" }), who: Who = signed ?? typed;
  const [picked, setPay] = useState<QrPayment | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PlaceError>(null);
  const k = (what: string) => `qm:${what}:${businessId}`;
  const quiet = k("install"), place = k("table"), me = k("me");
  const cart = useCart(menu, k("cart"));
  const { orders, live, stale, now, put, load, forget } = useOrders(k("orders"), token);
  const myId = useCallback(() => signed?.device ?? deviceId(`qm:device:${businessId}`), [businessId, signed?.device]);
  const push = usePush(ask?.push ?? null, token, k("push"), myId);
  const pay = picked && ask?.payments.includes(picked) ? picked : ask?.payments[0] ?? null;

  useEffect(() => {
    if (table) write(place, { token, name: table, link, at: Date.now() });
    else {
      const seen = read<{ name: string; token: string; link?: boolean; at: number }>(place);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- this phone's own memory, read once after loading
      if (seen && typeof seen.name === "string" && typeof seen.token === "string" && Date.now() - seen.at < TABLE_REMEMBERED_MS) setAt({ name: seen.name, token: seen.token, link: seen.link === true });
    }
  }, [table, link, token, place]);
  useEffect(() => {
    const w = read<Who & { at: number }>(me);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- as above
    if (w && Date.now() - w.at < CART_KEPT_MS) setWho({ name: String(w.name ?? ""), phone: String(w.phone ?? "") });
  }, [me]);

  // the phone's Back button closes the cart or the order, not the menu
  const show = useCallback((v: "cart" | "me" | { order: string }) => { if (!(history.state as { qm?: boolean } | null)?.qm) history.pushState({ ...history.state, qm: true }, ""); setError(null); setView(v); }, []);
  const back = useCallback(() => { if ((history.state as { qm?: boolean } | null)?.qm) history.back(); else setView("menu"); }, []);
  useEffect(() => { const on = () => setView("menu"); window.addEventListener("popstate", on); return () => window.removeEventListener("popstate", on); }, []);

  useEffect(() => {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/m/sw.js", { scope: "/m/" }).catch(() => undefined);
    if (!install) return;
    if (isInstalled()) return;
    const offer = (kind: "ask" | "ios") => { setHow(kind); const closed = read<number>(quiet); if (!closed || Date.now() - closed > INSTALL_QUIET_MS) setSheet(true); };
    // iPhone and iPad have no install question: the sheet shows the two steps instead
    const ios = isIos();
    const ready = () => { if (window.__qmInstall) offer("ask"); };
    const done = () => { window.__qmInstall = null; setHow(null); setSheet(false); };
    const t = setTimeout(() => (ios ? offer("ios") : ready()), 1200);
    window.addEventListener("qm-install", ready); window.addEventListener("appinstalled", done);
    return () => { clearTimeout(t); window.removeEventListener("qm-install", ready); window.removeEventListener("appinstalled", done); };
  }, [install, quiet]);

  // Razorpay's window opens at once when their script is already here
  const payingNow = view === "cart" && pay === "online";
  useEffect(() => { if (payingNow) loadCheckout().catch(() => undefined); }, [payingNow]);

  const close = () => { write(quiet, Date.now()); setSheet(false); };
  const go = async () => {
    const e = window.__qmInstall; close(); if (!e) return;
    window.__qmInstall = null; // the browser lets it be asked once
    await e.prompt(); await e.userChoice.catch(() => null); setHow(null);
  };

  const placeOrder = async () => {
    if (!at || !pay || busy) return;
    wakeSound(); setBusy(true); setError(null);
    const r = await post(`/m/${at.token}/order`, { lines: cart.lines.map((l) => ({ id: l.id, qty: l.qty, note: l.note, price: l.choice.price })), name: who.name, phone: who.phone, payment: pay, prices: menu.group && useGroup ? "group" : "normal", key: cart.key(), device: myId() });
    setBusy(false);
    if (!r.ok) { setError(r); if (r.reload) router.refresh(); return; }
    if (!signed) keepWho(me, who);
    if (r.signedIn && !signed) router.refresh(); // the page comes back signed in, at their own prices
    cart.clear(); put(r.order, true); push.renew(); show({ order: r.order.id });
    await after(r);
  };
  const LOST = "No answer from the shop. Check your internet and try again.";
  const signIn = async () => {
    if (busy) return;
    setBusy(true); setError(null);
    const r = await post<object>(`/m/${token}/me`, { name: typed.name, phone: typed.phone, device: myId() }, LOST);
    setBusy(false);
    if (r.ok) router.refresh(); else setError(r);
  };
  const signOut = async () => {
    if (busy) return;
    setBusy(true); setError(null);
    const r = await post<object>(`/m/${token}/me`, { out: true }, LOST);
    setBusy(false);
    if (!r.ok) return setError(r);
    write(me, null); setWho({ name: "", phone: "" }); forget(); router.refresh();
  };
  const openPast = async (id: string) => {
    if (busy) return;
    setBusy(true); setError(null);
    const got = await load([id]);
    setBusy(false);
    if (got) show({ order: id }); else setError({ message: "This order didn't open. Check your internet and try again." });
  };
  /** One step on an order: cancel it, pay it, pay the staff instead, or look whether the money came in. */
  const step = async (id: string, body: { do: string } & Record<string, unknown>) => {
    if (busy) return;
    wakeSound(); setBusy(true); setError(null);
    const r = await post(`/m/${token}/order/${id}`, body);
    setBusy(false);
    if (r.ok) { put(r.order); await after(r); } else setError(r);
  };
  /** Razorpay's window, when the answer brings one, and what came of it. */
  const after = async (r: Answer & { ok: true }) => {
    if (r.payError) setError({ message: r.payError });
    if (!r.pay) return;
    setBusy(true);
    try {
      const got = await openCheckout(r.pay, menu.colors.button).catch(() => undefined);
      if (got === undefined) return setError({ message: "The payment window didn't open. Check your internet, then tap Pay again." });
      const a = await post(`/m/${token}/order/${r.order.id}`, got ? { do: "verify", ...got } : { do: "check" });
      if (a.ok) { put(a.order); if (a.payError) setError({ message: a.payError }); }
      else setError({ message: got ? "We couldn't confirm your payment yet. Check your internet, then tap Pay again: we look for it first, so you don't pay twice." : a.message });
    } finally { setBusy(false); }
  };
  // back on the page with an order still to pay (it was closed, or the bank's app took over): did the money come in?
  const unpaid = live.filter((o) => o.online?.state === "due").map((o) => o.id).join(), asked = useRef("");
  useEffect(() => {
    if (!unpaid || busy || asked.current === unpaid) return;
    asked.current = unpaid;
    for (const id of unpaid.split(",")) void post(`/m/${token}/order/${id}`, { do: "check" }).then((r) => { if (r.ok) put(r.order); });
  }, [unpaid, busy, token, put]);

  const vars = colorVars(menu.colors) as CSSProperties, latest = live[0], open = typeof view === "object" ? orders.find((o) => o.id === view.order) : undefined;
  const bottom = (latest || (ask && (!at || ask.closed))) && <>
    {latest && <button type="button" className="qm-strip" onClick={() => show({ order: latest.id })}><span>{latest.number ? `Order ${latest.number}` : "Your order"}</span><b>{stateWords(latest, null).title}{latest.stage === "accepted" && readyIn(latest.readyAt, now) ? `, ready ${readyIn(latest.readyAt, now)}` : latest.stage === "paying" ? ", tap to pay" : ""}</b></button>}
    {ask && !at && <p className="qm-strip">Scan the code on your table to order.</p>}
    {ask && at && ask.closed && <p className="qm-strip">The shop is closed now. You can still read the menu.</p>}
  </>;
  return (
    <div style={{ position: "relative" }}>
      <GuestMenu menu={menu} table={seat} page prices={{ useGroup, onChange: (g) => { setUseGroup(g); setError(null); } }} cart={ask && at && !ask.closed ? cart : null} onCart={() => show("cart")} account={canSignIn ? { name: signed?.name ?? null, onOpen: () => show("me") } : null} bottom={bottom}>
        {orders.length > 0 && !latest && <button type="button" onClick={() => show({ order: orders[0]!.id })}>Your orders</button>}
        {how && <button type="button" onClick={() => setSheet(true)}>Install this menu</button>}
        {push.offers === true && <button type="button" onClick={() => void push.setOffer(false)}>Stop offers</button>}
        {push.offers === "stopped" && <span role="status">Offers stopped</span>}
      </GuestMenu>
      {view === "cart" && ask && at && <CartPanel vars={vars} table={seat} prices={menu.group ? (useGroup ? menu.group : "Normal price") : null} cart={cart} ask={ask} sym={menu.sym} signed={!!signed} remembers={canSignIn && ask.name !== "off"} onSignOut={signOut} who={who} setWho={(w) => { setWho(w); setError(null); }} pay={pay} setPay={setPay} busy={busy} error={error} onPlace={placeOrder} onBack={back} />}
      {view === "me" && <AccountPanel vars={vars} token={token} sym={menu.sym} tz={tz} me={signed} who={typed} setWho={(w) => { setWho(w); setError(null); }} busy={busy} error={error} onSignIn={signIn} onSignOut={signOut} onOpen={openPast} onBack={back} />}
      {open && <OrderPanel key={open.id} vars={vars} order={open} others={orders.filter((o) => o.id !== open.id)} now={now} stale={stale} busy={busy} error={error?.message ?? null} push={push} askOffers={ask?.offers ?? false} onStep={(b) => step(open.id, b)} onOpen={(id) => show({ order: id })} onBack={back} />}
      {sheet && how && view === "menu" && (
        <Sheet vars={vars} label="Install this menu" onClose={close}>
          <h2>Keep this menu on your phone</h2>
          <p>Open it from your home screen, like an app. The menu works without installing too.</p>
          {how === "ask" ? <button type="button" className="qm-big" onClick={go}>Install</button>
            : <ol className="qm-steps"><li>Tap <b>Share</b> in your browser&apos;s bar.</li><li>Tap <b>Add to Home Screen</b>.</li></ol>}
          <button type="button" className="qm-big is-plain" onClick={close}>Not now</button>
        </Sheet>
      )}
    </div>
  );
}
