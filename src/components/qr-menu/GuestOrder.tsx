"use client";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { showMoney } from "@/components/store/show-money";
import { PAY_LABEL, PICKUP_CASH, ORDER_LIMITS, readyIn, type GuestOrder, type GuestStage, type QrPayment } from "@/lib/qr-menu/order";
import { checkNational, phonePlaceholder, showPhone } from "@/lib/phone-core";
import type { OrderAsk, PhoneCountry } from "@/lib/services/qr-menu-public";
import type { Cart } from "./useCart";
import { OFFERS_TEXT } from "@/lib/qr-menu/offers";
import type { Push } from "./usePush";

/** ₹180, not ₹180.00: whole prices are shorter, and two cards share a phone's width. */
export const price = (sym: string, v: string | number) => showMoney(sym, String(v)).replace(/\.0+$/, "");

/** Beside a price that the customer's price group makes lower. */
export const SPECIAL = "Special price for you";

/** minus, number, plus */
export function Stepper({ qty, name, onChange }: { qty: number; name: string; onChange: (n: number) => void }) {
  return <span className="qm-qty" role="group" aria-label={`How many ${name}`}><button type="button" aria-label={`One less ${name}`} onClick={() => onChange(qty - 1)}>−</button><b aria-live="polite">{qty}</b><button type="button" aria-label={`One more ${name}`} disabled={qty >= ORDER_LIMITS.quantity} onClick={() => onChange(qty + 1)}>+</button></span>;
}

/** A full page over the menu, in the shop's colours; a pasted design never reaches it (docs/42 §6). */
export function Panel({ vars, title, table, onBack, foot, children }: { vars: CSSProperties; title: string; table: string | null; onBack: () => void; foot?: ReactNode; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null), back = useRef(onBack);
  useEffect(() => { back.current = onBack; });
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") back.current(); };
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("keydown", key); before?.focus({ preventScroll: true }); };
  }, []);
  return (
    <div className="qm qm-panel" style={{ ...vars, outline: "none" }} ref={box} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
      <header className="qm-panelhead"><button type="button" className="qm-back" aria-label="Back to the menu" onClick={onBack}><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg></button><h2>{title}</h2>{table && <span className="qm-table">{table}</span>}</header>
      <div className="qm-panelbody"><div className="qm-panelinner">{children}</div></div>
      {foot && <div className="qm-panelfoot"><div className="qm-panelinner">{foot}</div></div>}
    </div>
  );
}

export type Who = { name: string; phone: string };
export type PlaceError = { message: string; field?: "name" | "phone" } | null;

/**
 * A guest's phone number: the business's own country code stands before it, and the number is checked as that country
 * writes it (docs/06 §17), here when the box is left and again by the server. Only one typed with its own + is another country's.
 */
export function PhoneField({ country, optional, value, error, onChange }: { country: PhoneCountry; optional: boolean; value: string; /** what the server said */ error: string | null; onChange: (v: string) => void }) {
  const [wrong, setWrong] = useState<string | null>(null), says = error ?? wrong, home = `+${country.dialCode}`, other = value.startsWith("+");
  const typed = (v: string) => { const t = v.trimStart(); setWrong(null); onChange(t.startsWith(home) ? t.slice(home.length).trimStart() : t); };
  const check = () => { const r = other ? null : checkNational(value, country); setWrong(r && !r.ok ? r.message : null); };
  return (
    <label className="qm-field"><span>Phone number{optional && <i> (optional)</i>}</span>
      <span className="qm-phone" data-wrong={says ? "" : undefined}>{!other && <b>{home}</b>}<input type="tel" inputMode="tel" autoComplete="tel" maxLength={30} placeholder={phonePlaceholder(country)} required={!optional} value={value} onChange={(e) => typed(e.target.value)} onBlur={check} aria-invalid={says ? true : undefined} /></span>
      {says && <em role="alert">{says}</em>}</label>
  );
}

export function CartPanel({ vars, table, prices, cart, ask, sym, signed, remembers, onSignOut, who, setWho, pay, setPay, busy, error, onPlace, onBack }: {
  vars: CSSProperties; /** null = from a shared link: picked up */ table: string | null; /** the prices chosen, when there is a choice */ prices: string | null; cart: Cart; ask: OrderAsk; sym: string; /** signed in: no need to ask who they are */ signed: boolean; /** giving both signs them in */ remembers: boolean; onSignOut: () => void; who: Who; setWho: (w: Who) => void; pay: QrPayment | null; setPay: (p: QrPayment) => void; busy: boolean; error: PlaceError; onPlace: () => void; onBack: () => void;
}) {
  const [noting, setNoting] = useState<number | null>(null);
  const total = cart.total.toDecimalPlaces(ask.round ? 0 : 2).toString();
  const nameField = ask.name !== "off" && (
    <label className="qm-field"><span>Your name{ask.name === "optional" && <i> (optional)</i>}</span>
      <input value={who.name} onChange={(e) => setWho({ ...who, name: e.target.value })} aria-invalid={error?.field === "name" || undefined} autoComplete="given-name" maxLength={ORDER_LIMITS.name} />
      {error?.field === "name" && <em role="alert">{error.message}</em>}</label>);
  return (
    <Panel vars={vars} title="Your order" table={table} onBack={onBack} foot={cart.lines.length > 0 && <>
      {error && (signed || !error.field) && <p className="qm-error" role="alert">{error.message}</p>}
      <button type="button" className="qm-big" disabled={busy || ask.closed || !pay} onClick={onPlace}>{busy ? "Placing your order…" : ask.closed ? "The shop is closed now" : `${pay === "online" ? "Pay" : "Place order ·"} ${price(sym, total)}`}</button>
    </>}>
      {!cart.lines.length ? <><p className="qm-empty">Your order is empty.</p>{error && <p className="qm-error" role="alert">{error.message}</p>}<button type="button" className="qm-big" onClick={onBack}>Back to the menu</button></> : <>
        <ul className="qm-lines">{cart.lines.map((l) => (
          <li key={l.id}>
            <div className="qm-line"><span className="qm-linename"><b>{l.name}</b><span>{price(sym, l.total)}</span>{l.choice.special && <em className="qm-special">{SPECIAL}</em>}</span><Stepper qty={l.qty} name={l.name} onChange={(n) => cart.set(l.id, n)} /></div>
            {noting === l.id || l.note ? <input className="qm-linenote" value={l.note} maxLength={ORDER_LIMITS.note} autoFocus={noting === l.id} aria-label={`Note for ${l.name}`} placeholder="Example: less spicy" onChange={(e) => { setNoting(l.id); cart.note(l.id, e.target.value); }} />
              : <button type="button" className="qm-link" onClick={() => setNoting(l.id)}>Add a note</button>}
          </li>))}</ul>
        <button type="button" className="qm-link" onClick={onBack}>Add more items</button>
        {signed ? <div className="qm-who"><span><b>{who.name}</b><span>{showPhone(who.phone, ask.country)}</span></span><button type="button" className="qm-link" disabled={busy} onClick={onSignOut}>Not you?</button></div> : <>
          {nameField}
          {ask.phone !== "off" && <PhoneField country={ask.country} optional={ask.phone === "optional"} value={who.phone} error={error?.field === "phone" ? error.message : null} onChange={(phone) => setWho({ ...who, phone })} />}
          {remembers && <p className="qm-paid">With both, this phone remembers you for next time.</p>}
        </>}
        {ask.payments.length > 1 ? <fieldset className="qm-pay"><legend>Payment</legend>{ask.payments.map((p) => <label key={p}><input type="radio" name="qm-pay" checked={pay === p} onChange={() => setPay(p)} />{p === "cash" && !table ? PICKUP_CASH : PAY_LABEL[p]}</label>)}</fieldset>
          : <p className="qm-paid">{ask.payments[0] && payWord(ask.payments[0], table)}</p>}
        {prices && <p className="qm-paid">Prices: {prices}</p>}
        <p className="qm-total"><span>Total</span><b>{price(sym, total)}</b></p>
        {pay === "online" && ask.test && <p className="qm-paid">{TEST_PAY}</p>}
      </>}
    </Panel>
  );
}
const PAY_WORD: Record<QrPayment, string> = { later: "You pay the staff later.", cash: "You pay cash at the table.", online: "You pay now, by UPI, card or net banking." };
const payWord = (p: QrPayment, table: string | null) => (p === "cash" && !table ? "You pay cash when you collect it." : PAY_WORD[p]);
const TEST_PAY = "Test payment: no real money is taken.";

/** One or two words, for a list. */
export const stageTitle = (s: GuestStage) => ({ paying: "Not paid yet", waiting: "Waiting", accepted: "Accepted", ready: "Ready", done: "Completed", cancelled: "Cancelled" })[s];
/** The order's state in words a guest understands. `soon` = "in about 12 minutes". */
export function stateWords(o: GuestOrder, soon: string | null): { title: string; text: string } {
  switch (o.stage) {
    case "paying": return { title: "Not paid yet", text: "Pay to send your order to the shop. It is dropped if it isn't paid in 30 minutes." };
    case "waiting": return { title: "Waiting for the shop to accept", text: "Keep this page open. It changes by itself." };
    case "accepted": return { title: "Accepted", text: soon ? `Ready ${soon}.` : "The shop is preparing your order." };
    case "ready": return { title: "Ready", text: o.table ? `Your order for ${o.table} is ready.` : "Your order is ready." };
    case "done": return { title: "Completed", text: "Thank you. Enjoy your meal." };
    case "cancelled": return o.ended?.by === "guest" ? { title: "Cancelled", text: "You cancelled this order." } : o.ended?.by === "unpaid" ? { title: "Not ordered", text: "It wasn't paid in time, so the shop didn't get this order." }
      : { title: o.ended?.by === "refused" ? "Not accepted" : "Cancelled by the shop", text: o.ended?.reason ? `Reason: ${o.ended.reason}` : "Please ask the staff." };
  }
}
/** Offered after ordering, never before (docs/41 §6). */
function Notify({ push, askOffers }: { push: Push; /** the shop sends offers: a box of their own, never ticked for them */ askOffers: boolean }) {
  const { state, offers } = push, [yes, setYes] = useState(false);
  if (state === "hidden") return null;
  if (state === "on") return (
    <><p className="qm-paid">You get a message on this phone when your order changes{offers === true ? ", and offers from the shop" : ""}.</p>
      {offers === true ? <button type="button" className="qm-link" onClick={() => void push.setOffer(false)}>Stop offers</button> : askOffers && <button type="button" className="qm-link" onClick={() => void push.setOffer(true)}>{OFFERS_TEXT}</button>}
      <button type="button" className="qm-link" onClick={push.stop}>Stop messages</button></>
  );
  return (
    <section className="qm-notify"><h3>Get a message when your order changes</h3>
      {state === "ios" ? <><p>On iPhone this works after you add the menu to your Home Screen, and for orders you place from there.</p><ol className="qm-steps"><li>Tap <b>Share</b> in your browser&apos;s bar.</li><li>Tap <b>Add to Home Screen</b>.</li></ol></>
        : <><p>{state === "failed" ? "That didn't work. Check your internet and try again." : "You can close this page: we tell you when it is accepted and ready."}</p>{askOffers && <label className="qm-tick"><input type="checkbox" checked={yes} onChange={(e) => setYes(e.target.checked)} />{OFFERS_TEXT}</label>}<button type="button" className="qm-big is-plain" disabled={state === "busy"} onClick={() => void push.ask(askOffers && yes)}>{state === "busy" ? "Please wait…" : "Notify me"}</button></>}
    </section>
  );
}
const STEPS = ["waiting", "accepted", "ready"] as const;

export function OrderPanel({ vars, order, others, now, stale, busy, error, push, askOffers, onStep, onOpen, onBack }: {
  vars: CSSProperties; order: GuestOrder; others: GuestOrder[]; /** the server's time now */ now: number; stale: boolean; busy: boolean; error: string | null; push: Push; askOffers: boolean; onStep: (b: { do: string } & Record<string, unknown>) => void; onOpen: (id: string) => void; onBack: () => void;
}) {
  const [sure, setSure] = useState(false);
  const words = stateWords(order, readyIn(order.readyAt, now)), step = order.stage === "done" ? 3 : STEPS.indexOf(order.stage as "waiting"), due = order.online?.state === "due";
  return (
    <Panel vars={vars} title={order.number ? `Order ${order.number}` : "Your order"} table={order.table} onBack={onBack} foot={due
      ? <>{error && <p className="qm-error" role="alert">{error}</p>}<button type="button" className="qm-big" disabled={busy} onClick={() => onStep({ do: "pay" })}>{busy ? "Please wait…" : `Pay ${price(order.sym, order.total)}`}</button></>
      : <button type="button" className="qm-big" onClick={onBack}>Order more</button>}>
      <div className={`qm-state is-${order.stage}`} role="status"><h3>{words.title}</h3><p>{order.stage === "waiting" && push.state === "on" ? "You can close this page." : words.text}</p>
        {order.stage !== "cancelled" && <div className="qm-progress" aria-hidden="true">{STEPS.map((x, i) => <i key={x} className={i <= step ? "is-on" : undefined} />)}</div>}
        {order.token && order.stage !== "cancelled" && <p>Token <b>{order.token}</b></p>}
      </div>
      {(order.stage === "waiting" || order.stage === "accepted") && <Notify push={push} askOffers={askOffers} />}
      {stale && <p className="qm-error" role="alert">No internet. This may be out of date.</p>}
      <ul className="qm-lines">{order.items.map((l, i) => <li key={i}><div className="qm-line"><span className="qm-linename"><b>{l.qty} × {l.name}</b>{l.note && <span>{l.note}</span>}</span><span>{price(order.sym, l.total)}</span></div></li>)}</ul>
      <p className="qm-total"><span>Total</span><b>{price(order.sym, order.total)}</b></p>
      {order.stage !== "cancelled" && <p className="qm-paid">{order.online?.state === "paid" ? "Paid online." : order.paid ? "Paid." : due ? "Not paid yet." : order.payment ? payWord(order.payment, order.table) : null}</p>}
      {order.online?.state === "returning" && <p className="qm-paid">Your money is on its way back to you. UPI takes minutes, a card 5 to 7 days.</p>}
      {order.stage === "cancelled" && order.online?.state === "paid" && <p className="qm-paid">You paid for this order. Please ask the staff about your money.</p>}
      {order.online?.test && <p className="qm-paid">{TEST_PAY}</p>}
      {due && order.online!.instead.map((p) => <button key={p} type="button" className="qm-big is-plain" disabled={busy} onClick={() => onStep({ do: "switch", payment: p })}>{p === "later" ? "Pay the staff later" : order.table ? "Pay cash at the table" : PICKUP_CASH}</button>)}
      {error && !due && <p className="qm-error" role="alert">{error}</p>}
      {order.canCancel && (sure
        ? <div className="qm-sure"><p>{order.online?.state === "paid" ? "Cancel this order? Your money is sent back." : "Cancel this order?"}</p><button type="button" className="qm-big is-plain" disabled={busy} onClick={() => onStep({ do: "cancel" })}>{busy ? "Cancelling…" : "Yes, cancel it"}</button><button type="button" className="qm-link" onClick={() => setSure(false)}>Keep it</button></div>
        : <button type="button" className="qm-link" onClick={() => setSure(true)}>Cancel this order</button>)}
      {others.length > 0 && <section><h3 className="qm-otherhead">Your other orders</h3>{others.map((o) => <button key={o.id} type="button" className="qm-other" onClick={() => onOpen(o.id)}><span>{o.number ?? "Order"} · {price(o.sym, o.total)}</span><b>{stateWords(o, null).title}</b></button>)}</section>}
    </Panel>
  );
}
