"use client";
import { useEffect, useState, type CSSProperties } from "react";
import { showPhone } from "@/lib/phone-core";
import type { PhoneCountry } from "@/lib/services/qr-menu-public";
import { ORDER_LIMITS, type PastOrder } from "@/lib/qr-menu/order";
import { Panel, PhoneField, price, stageTitle, type PlaceError, type Who } from "./GuestOrder";

/**
 * docs/41 §6a — signing in on the menu with a name and a phone number, and a signed-in guest's own page: who they are,
 * the orders they placed from this browser, and Sign out.
 */
export function AccountPanel({ vars, country, token, sym, tz, me, who, setWho, busy, error, onSignIn, onSignOut, onOpen, onBack }: {
  vars: CSSProperties; country: PhoneCountry; token: string; sym: string; tz: string; /** signed in as */ me: Who | null; who: Who; setWho: (w: Who) => void; busy: boolean; error: PlaceError; onSignIn: () => void; onSignOut: () => void; onOpen: (id: string) => void; onBack: () => void;
}) {
  const [past, setPast] = useState<PastOrder[] | "failed" | null>(null), [tries, setTries] = useState(0), signed = !!me;
  useEffect(() => {
    if (!signed) return;
    let gone = false;
    fetch(`/m/${token}/me`, { cache: "no-store" }).then(async (r) => { if (!r.ok) throw new Error(); return ((await r.json()) as { orders: PastOrder[] }).orders; }).then((o) => { if (!gone) setPast(o); }).catch(() => { if (!gone) setPast("failed"); });
    return () => { gone = true; };
  }, [signed, token, tries]);

  if (!me) {
    return (
      <Panel vars={vars} title="Sign in" table={null} onBack={onBack}>
        <form onSubmit={(e) => { e.preventDefault(); onSignIn(); }}>
          <p className="qm-paid">This phone remembers you, so your next order is quicker and you can see your earlier ones.</p>
          <label className="qm-field"><span>Your name</span><input value={who.name} required onChange={(e) => setWho({ ...who, name: e.target.value })} aria-invalid={error?.field === "name" || undefined} autoComplete="given-name" maxLength={ORDER_LIMITS.name} />
            {error?.field === "name" && <em role="alert">{error.message}</em>}</label>
          <PhoneField country={country} optional={false} value={who.phone} error={error?.field === "phone" ? error.message : null} onChange={(phone) => setWho({ ...who, phone })} />
          {error && !error.field && <p className="qm-error" role="alert">{error.message}</p>}
          <button type="submit" className="qm-big" disabled={busy}>{busy ? "Please wait…" : "Sign in"}</button>
          <button type="button" className="qm-big is-plain" onClick={onBack}>Continue as guest</button>
        </form>
      </Panel>
    );
  }
  const when = (at: string) => new Date(at).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz });
  return (
    <Panel vars={vars} title="Your account" table={null} onBack={onBack}>
      <div className="qm-who"><span><b>{me.name}</b><span>{showPhone(me.phone, country)}</span></span><button type="button" className="qm-link" disabled={busy} onClick={onSignOut}>Sign out</button></div>
      {error && <p className="qm-error" role="alert">{error.message}</p>}
      <h3 className="qm-otherhead">Your orders</h3>
      {past === null ? <p className="qm-paid" role="status">Loading…</p>
        : past === "failed" ? <><p className="qm-error" role="alert">Your orders didn&apos;t load. Check your internet.</p><button type="button" className="qm-link" onClick={() => { setPast(null); setTries((n) => n + 1); }}>Try again</button></>
        : !past.length ? <p className="qm-paid">No orders yet. The ones you place from this phone show here.</p>
        : past.map((o) => (
          <button key={o.id} type="button" className="qm-past" disabled={busy} onClick={() => onOpen(o.id)}>
            <span><b>{o.number ? `Order ${o.number}` : "Order"}</b><b>{price(sym, o.total)}</b></span>
            <span><span>{when(o.placedAt)}</span><span>{stageTitle(o.stage)}</span></span>
            <span className="qm-pastitems">{o.items}</span>
          </button>))}
    </Panel>
  );
}
