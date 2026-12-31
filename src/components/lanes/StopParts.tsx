"use client";
import { useMessages } from "@/components/messages/MessageTemplates";
import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Badge } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { fmt } from "@/components/documents/money";
import { WhatsAppSendModal } from "@/components/phone/WhatsAppSend";
import { PhoneText } from "@/components/phone/PhoneText";
import { formatDistance, hasCoords, mapsNavigateUrl, mapsViewUrl, nearestOf, type Point } from "@/lib/geo";

/** What every stop card needs, whether it comes from the lane or from a running trip. */
export type StopLike = Point & {
  contactId: number; name: string; mobile: string | null; address: string | null;
  due: string; creditLimit: string | null; whatsappOptOut: boolean;
};

/**
 * Credit used, as Quikpair's `creditUtilization`: the share of the limit the due has eaten. Null when there is no
 * limit or nothing is owed — a stop without a limit is not "0 % used", it is simply not limited.
 */
export function creditUse(due: string, limit: string | null) {
  const d = Number(due), l = limit == null ? 0 : Number(limit);
  if (!(l > 0) || !(d > 0.005)) return null;
  const pct = Math.round((d / l) * 100);
  return { pct, tone: pct >= 100 ? "red" : pct >= 80 ? "amber" : "green" } as const;
}

// Blue and white, red only as the warning: over the limit is red, close to it a strong blue, comfortably inside a soft one.
const EDGE = { red: "border-l-stop", amber: "border-l-accent", green: "border-l-[#9db8ec]" } as const;

/**
 * One stop as a card — the same row on a phone and a desk, because the lane is worked from a phone. The left edge
 * carries the credit colour, the number badge the visit order (or ✓ / – once done on a trip).
 */
export function StopCard({ stop, index, sym, status, distanceM, active, flash, dim, lead, meta, actions }: {
  stop: StopLike; index: number; sym: string;
  status?: "pending" | "visited" | "skipped";
  distanceM: number | null; active?: boolean; flash?: boolean; dim?: boolean;
  /** drag grip / reorder controls, before the number */
  lead?: ReactNode;
  /** extra line under the due (last visit, sold here, skip reason…) */
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  const due = Number(stop.due);
  const use = creditUse(stop.due, stop.creditLimit);
  const near = distanceM != null && distanceM <= 500;
  return (
    <div
      id={`stop-${stop.contactId}`}
      className={`flex items-start gap-2 rounded-md border border-l-4 bg-white px-2.5 py-2 shadow-[var(--shadow)] transition-shadow sm:px-3
        ${use ? EDGE[use.tone] : "border-l-line"}
        ${flash ? "ring-2 ring-brand" : active ? "border-brand-2 ring-1 ring-brand/30" : near ? "border-[#c9d9f8] ring-1 ring-[#c9d9f8]" : "border-line"}
        ${dim ? "opacity-70" : ""}`}
    >
      {lead}
      <span className={`mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[12px] font-bold ${status === "visited" ? "bg-brand-soft text-accent" : status === "skipped" ? "bg-[#f1f3f6] text-ink-soft" : hasCoords(stop) ? "bg-brand-soft text-brand-2" : "bg-white text-accent-2 ring-1 ring-inset ring-accent"}`}
        title={hasCoords(stop) ? undefined : "No map pin"}>
        {status === "visited" ? "✓" : status === "skipped" ? "–" : index + 1}
      </span>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <Link href={`/contacts/${stop.contactId}`} className="min-w-0 truncate font-medium text-brand hover:underline">{stop.name}</Link>
          {near && <Badge tone="green">{formatDistance(distanceM)}</Badge>}
          {!hasCoords(stop) && <span className="text-[11px] text-accent-2">no map pin</span>}
        </div>
        <p className="truncate text-[12px] text-ink-soft">
          {stop.mobile ? <a href={`tel:${stop.mobile}`} className="text-brand"><PhoneText value={stop.mobile} /></a> : null}
          {stop.address ? `${stop.mobile ? " · " : ""}${stop.address}` : ""}
        </p>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px]">
          {due > 0.005
            ? <span className="font-semibold text-stop">Due {fmt(stop.due, sym)}</span>
            : due < -0.005 ? <span className="font-semibold text-accent">In credit {fmt(-due, sym)}</span>
              : <span className="text-accent">No due</span>}
          {use && <Badge tone={use.tone === "red" ? "red" : use.tone === "amber" ? "amber" : "green"}>{use.pct}% of limit</Badge>}
          {meta}
        </div>
      </div>

      {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
    </div>
  );
}

/** Square, thumb-sized on a phone; a labelled button from `sm` up. */
export function StopAction({ label, icon, tone = "plain", onClick, href, title }: {
  label: string; icon: string; tone?: "money" | "brand" | "plain"; onClick?: () => void; href?: string; title?: string;
}) {
  const cls = `inline-flex h-9 min-w-9 items-center justify-center gap-1 rounded-md border px-2 text-[13px] font-semibold active:scale-95 sm:h-[30px] sm:px-3
    ${tone === "money" ? "border-accent bg-accent text-white hover:bg-accent-2" : tone === "brand" ? "border-brand-2 bg-brand text-white hover:bg-brand-2" : "border-line bg-white text-ink hover:bg-zebra"}`;
  const body = <><span aria-hidden className="sm:hidden">{icon}</span><span className="max-sm:sr-only">{label}</span></>;
  return href
    ? <Link href={href} className={cls} title={title ?? label}>{body}</Link>
    : <button type="button" onClick={onClick} className={cls} title={title ?? label}>{body}</button>;
}

export type MenuEntry = { label: string; onClick?: () => void; href?: string; external?: boolean; hidden?: boolean };

/**
 * The ⋯ sheet of a stop (Quikpair's More sheet): look at the shop on a map, drive there, call, send a WhatsApp
 * reminder of the due, open the statement and the sales — plus whatever the screen adds (skip, note, pin…).
 */
export function StopMoreSheet({ stop, sym, businessName, extra, onClose }: {
  stop: StopLike; sym: string; businessName: string; extra?: MenuEntry[]; onClose: () => void;
}) {
  const [remind, setRemind] = useState(false), { fill } = useMessages();
  const due = Number(stop.due);
  const items: MenuEntry[] = [
    ...(extra ?? []),
    { label: "Look at the shop on the map", href: hasCoords(stop) ? mapsViewUrl(stop) : undefined, external: true, hidden: !hasCoords(stop) },
    { label: "Drive here (Google Maps)", href: hasCoords(stop) ? mapsNavigateUrl(stop) : undefined, external: true, hidden: !hasCoords(stop) },
    { label: stop.mobile ? "Call" : "Call (no number saved)", href: stop.mobile ? `tel:${stop.mobile}` : undefined, external: true, hidden: !stop.mobile },
    { label: due > 0.005 ? `Send a reminder of ${fmt(due, sym)} on WhatsApp` : "Send a WhatsApp message", onClick: () => setRemind(true), hidden: !stop.mobile },
    { label: "Statement", href: `/contacts/${stop.contactId}` },
    { label: "Their sales", href: `/sales?contactId=${stop.contactId}` },
  ];
  const text = due > 0.005
    ? fill("contact.reminder", { customer: stop.name, shop: businessName, due: `${sym}${due.toFixed(2)}`, oldest_line: "", statement_line: "" })
    : `Dear ${stop.name}, `;
  if (remind) {
    return <WhatsAppSendModal title={`WhatsApp — ${stop.name}`} to={[{ label: "Mobile", value: stop.mobile }]} message={text} optOut={stop.whatsappOptOut} onClose={onClose} onSent={onClose} />;
  }
  return (
    <Modal title={stop.name} onClose={onClose} width="w-[380px]">
      <div className="flex flex-col text-[14px]">
        {items.filter((i) => !i.hidden).map((i) => {
          const cls = "rounded-md px-3 py-2.5 text-left hover:bg-sel max-sm:py-3";
          if (i.href && i.external) return <a key={i.label} href={i.href} target={i.href.startsWith("tel:") ? undefined : "_blank"} rel="noopener noreferrer" className={cls} onClick={onClose}>{i.label}</a>;
          if (i.href) return <Link key={i.label} href={i.href} className={cls}>{i.label}</Link>;
          return <button key={i.label} type="button" className={cls} onClick={i.onClick}>{i.label}</button>;
        })}
      </div>
    </Modal>
  );
}

/**
 * Bring the right stop into view on a long round: `?focus=<contactId>` first (a deep link from the dashboard), else the
 * nearest stop the first time a position arrives. Only once each — the list must not jump while the rep scrolls.
 * Returns the id to flash for a moment.
 */
export function useStopFocus(stops: Array<Point & { contactId: number }>, me: { lat: number; lng: number } | null, focusId: number | null) {
  const done = useRef(false);
  const [flash, setFlash] = useState<number | null>(null);
  useEffect(() => {
    if (done.current) return;
    let id: number | null = null;
    if (focusId && stops.some((s) => s.contactId === focusId)) id = focusId;
    else if (me) id = nearestOf(me, stops)?.stop.contactId ?? null;
    if (id == null) return;
    done.current = true;
    const target = id;
    let fired = false;
    const t = setTimeout(() => {
      fired = true;
      document.getElementById(`stop-${target}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      setFlash(target);
      setTimeout(() => setFlash(null), 2000);
    }, 150);
    // Cancelled before it ran (a re-render, or React's double effect in development): let the next run do it.
    return () => { if (!fired) { clearTimeout(t); done.current = false; } };
  }, [stops, me, focusId]);
  return flash;
}

/** "You are at …": the stop within walking distance, with the two things a rep does there. */
export function NearestBanner({ name, distanceM, onShow, actions }: { name: string; distanceM: number; onShow: () => void; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-[#c9d9f8] bg-brand-soft px-3 py-2 text-[13px]">
      <span className="font-semibold text-accent">Nearest</span>
      <button type="button" onClick={onShow} className="min-w-0 flex-1 truncate text-left underline-offset-2 hover:underline">{name} · {formatDistance(distanceM)} away</button>
      {actions}
    </div>
  );
}

/**
 * After a bill raised from a round the sale form comes back here (`?bill=&billNo=`) rather than to the invoice, so the
 * rep stays on the round — and the bill is one tap away to print or share.
 */
export function BillSavedStrip() {
  const sp = useSearchParams();
  const router = useRouter();
  const bill = Number(sp.get("bill"));
  if (!(bill > 0)) return null;
  const dismiss = () => {
    const q = new URLSearchParams(sp.toString());
    q.delete("bill"); q.delete("billNo");
    router.replace(`?${q.toString()}`, { scroll: false });
  };
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-[#c9d9f8] bg-brand-soft px-3 py-2 text-[13px]">
      <span className="font-semibold text-accent">✓ Bill {sp.get("billNo") ?? ""} saved</span>
      <span className="flex-1" />
      <Link href={`/sales/${bill}`} className="inline-flex h-8 items-center rounded-md border border-brand-2 bg-brand px-3 font-semibold text-white hover:bg-brand-2">Open to print or share</Link>
      <button type="button" onClick={dismiss} className="h-8 rounded-md px-2 text-ink-soft hover:bg-white" aria-label="Dismiss">✕</button>
    </div>
  );
}
