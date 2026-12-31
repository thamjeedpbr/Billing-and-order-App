"use client";
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { useRouter } from "next/navigation";
import { CART_KEPT_MS, readyIn, type GuestOrder, type QrPayment } from "@/lib/qr-menu/order";
import { colorVars, INSTALL_QUIET_MS, TABLE_REMEMBERED_MS, type GuestMenuData } from "@/lib/qr-menu/rules";
import type { OrderAsk } from "@/lib/services/qr-menu-public";
import { GuestMenu, Sheet } from "./GuestMenu";
import { CartPanel, OrderPanel, stateWords, type PlaceError, type Who } from "./GuestOrder";
import { randomId, readPhone as read, useCart, writePhone as write } from "./useCart";
import { useOrders, wakeSound } from "./useOrders";

/** Chrome's own install question, kept until our button is pressed (caught early by the page's small script). */
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
declare global { interface Window { __qmInstall?: InstallEvent | null } }
type Answer = { ok: true; order: GuestOrder } | { ok: false; message: string; field?: "name" | "phone"; reload?: boolean };
const post = async (url: string, body: unknown): Promise<Answer> => {
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    return (await r.json()) as Answer;
  } catch { return { ok: false, message: "No answer from the shop. Check your internet and try again. It won't be ordered twice." }; }
};
/** This phone's own id at the shop: made here, meaning nothing anywhere else. */
const deviceId = (k: string) => { const had = read<string>(k); if (typeof had === "string" && /^[0-9a-f]{32}$/.test(had)) return had; const id = randomId(); write(k, id); return id; };

/**
 * docs/41 §3a, §6 — the public page around the menu: remembers the scanned table for 4 hours (the installed menu opens
 * without one), takes the order and follows it, and offers to install on the first visit.
 */
export function GuestPage({ menu, table, token, businessId, install, order: ask }: { menu: GuestMenuData; table: string | null; token: string; businessId: number; install: boolean; order: OrderAsk | null }) {
  const router = useRouter();
  const [at, setAt] = useState<{ name: string; token: string } | null>(table ? { name: table, token } : null);
  const [how, setHow] = useState<"ask" | "ios" | null>(null);
  const [sheet, setSheet] = useState(false);
  const [view, setView] = useState<"menu" | "cart" | { order: string }>("menu");
  const [who, setWho] = useState<Who>({ name: "", phone: "" });
  const [picked, setPay] = useState<QrPayment | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PlaceError>(null);
  const k = (what: string) => `qm:${what}:${businessId}`;
  const quiet = k("install"), place = k("table"), me = k("me");
  const cart = useCart(menu, k("cart"));
  const { orders, live, stale, now, put } = useOrders(k("orders"), token);
  const pay = picked && ask?.payments.includes(picked) ? picked : ask?.payments[0] ?? null;

  useEffect(() => {
    if (table) write(place, { token, name: table, at: Date.now() });
    else {
      const seen = read<{ name: string; token: string; at: number }>(place);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- this phone's own memory, read once after loading
      if (seen && typeof seen.name === "string" && typeof seen.token === "string" && Date.now() - seen.at < TABLE_REMEMBERED_MS) setAt({ name: seen.name, token: seen.token });
    }
  }, [table, token, place]);
  useEffect(() => {
    const w = read<Who & { at: number }>(me);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- as above
    if (w && Date.now() - w.at < CART_KEPT_MS) setWho({ name: String(w.name ?? ""), phone: String(w.phone ?? "") });
  }, [me]);

  // the phone's Back button closes the cart or the order, not the menu
  const show = useCallback((v: "cart" | { order: string }) => { if (!(history.state as { qm?: boolean } | null)?.qm) history.pushState({ ...history.state, qm: true }, ""); setError(null); setView(v); }, []);
  const back = useCallback(() => { if ((history.state as { qm?: boolean } | null)?.qm) history.back(); else setView("menu"); }, []);
  useEffect(() => { const on = () => setView("menu"); window.addEventListener("popstate", on); return () => window.removeEventListener("popstate", on); }, []);

  useEffect(() => {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/m/sw.js", { scope: "/m/" }).catch(() => undefined);
    if (!install) return;
    const app = matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
    if (app) return;
    const offer = (kind: "ask" | "ios") => { setHow(kind); const closed = read<number>(quiet); if (!closed || Date.now() - closed > INSTALL_QUIET_MS) setSheet(true); };
    // iPhone and iPad have no install question: the sheet shows the two steps instead
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const ready = () => { if (window.__qmInstall) offer("ask"); };
    const done = () => { window.__qmInstall = null; setHow(null); setSheet(false); };
    const t = setTimeout(() => (ios ? offer("ios") : ready()), 1200);
    window.addEventListener("qm-install", ready); window.addEventListener("appinstalled", done);
    return () => { clearTimeout(t); window.removeEventListener("qm-install", ready); window.removeEventListener("appinstalled", done); };
  }, [install, quiet]);

  const close = () => { write(quiet, Date.now()); setSheet(false); };
  const go = async () => {
    const e = window.__qmInstall; close(); if (!e) return;
    window.__qmInstall = null; // the browser lets it be asked once
    await e.prompt(); await e.userChoice.catch(() => null); setHow(null);
  };

  const placeOrder = async () => {
    if (!at || !pay || busy) return;
    wakeSound(); setBusy(true); setError(null);
    const r = await post(`/m/${at.token}/order`, { lines: cart.lines.map((l) => ({ id: l.id, qty: l.qty, note: l.note, price: l.choice.price })), ...who, payment: pay, key: cart.key(), device: deviceId(k("device")) });
    setBusy(false);
    if (!r.ok) { setError(r); if (r.reload) router.refresh(); return; }
    write(me, { ...who, at: Date.now() });
    cart.clear(); put(r.order, true); show({ order: r.order.id });
  };
  const cancel = async (id: string) => {
    setBusy(true); setError(null);
    const r = await post(`/m/${token}/order/${id}`, {});
    setBusy(false);
    if (r.ok) put(r.order); else setError(r);
  };

  const vars = colorVars(menu.colors) as CSSProperties, latest = live[0], open = typeof view === "object" ? orders.find((o) => o.id === view.order) : undefined;
  const bottom = (latest || (ask && (!at || ask.closed))) && <>
    {latest && <button type="button" className="qm-strip" onClick={() => show({ order: latest.id })}><span>{latest.number ? `Order ${latest.number}` : "Your order"}</span><b>{stateWords(latest, null).title}{latest.stage === "accepted" && readyIn(latest.readyAt, now) ? `, ready ${readyIn(latest.readyAt, now)}` : ""}</b></button>}
    {ask && !at && <p className="qm-strip">Scan the code on your table to order.</p>}
    {ask && at && ask.closed && <p className="qm-strip">The shop is closed now. You can still read the menu.</p>}
  </>;
  return (
    <div style={{ position: "relative" }}>
      <GuestMenu menu={menu} table={at?.name ?? null} page cart={ask && at && !ask.closed ? cart : null} onCart={() => show("cart")} bottom={bottom}>
        {orders.length > 0 && !latest && <button type="button" onClick={() => show({ order: orders[0]!.id })}>Your orders</button>}
        {how && <button type="button" onClick={() => setSheet(true)}>Install this menu</button>}
      </GuestMenu>
      {view === "cart" && ask && at && <CartPanel vars={vars} table={at.name} cart={cart} ask={ask} sym={menu.sym} who={who} setWho={(w) => { setWho(w); setError(null); }} pay={pay} setPay={setPay} busy={busy} error={error} onPlace={placeOrder} onBack={back} />}
      {open && <OrderPanel key={open.id} vars={vars} order={open} others={orders.filter((o) => o.id !== open.id)} now={now} stale={stale} busy={busy} error={error?.message ?? null} onCancel={() => cancel(open.id)} onOpen={(id) => show({ order: id })} onBack={back} />}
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
