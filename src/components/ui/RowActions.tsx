"use client";
import Link from "next/link";
import { createContext, useContext, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/shell/icons";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/toast";
import { BottomSheet } from "./phone";

/** Compact icon toolbar for grid rows (Quikpair desktop-view pattern). Items: link, action (with optional confirm), button (opens something the parent owns, e.g. a modal) or disabled placeholder. */
export type RowAction = (
  | { kind: "link"; icon: string; title: string; href: string; tone?: "brand" | "green" | "amber" | "red" }
  | { kind: "action"; icon: string; title: string; tone?: "brand" | "green" | "amber" | "red"; confirm?: { title: string; message: string; label?: string; danger?: boolean }; run: () => Promise<{ ok: boolean; error?: { message: string } }>; done?: string }
  | { kind: "button"; icon: string; title: string; tone?: "brand" | "green" | "amber" | "red"; onClick: () => void }
) & {
  /** its word on a phone card's button, where `title` is too long (five buttons share one line) */ short?: string;
  /** the letter that presses it on the row the keyboard cursor is on (InfiniteTable keys), e.g. "p" */ rowKey?: string;
}
  | { kind: "soon"; icon: string; title: string };

const TONE = { brand: "hover:bg-brand-soft hover:text-brand-2", green: "hover:bg-brand-soft hover:text-accent", amber: "hover:bg-brand-soft hover:text-accent-2", red: "hover:bg-red-50 hover:text-red-700" };
const base = "inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-soft";

/** True inside a phone card (InfiniteTable): the same actions draw as the card's button row. */
export const InCard = createContext(false);

export function RowActions({ items }: { items: RowAction[] }) {
  const card = useContext(InCard);
  if (card) return <CardRow items={items} />;
  return <span className="inline-flex items-center gap-0.5 whitespace-nowrap">{items.map((a, i) => <One key={i} a={a} />)}</span>;
}

type Act = Exclude<RowAction, { kind: "soon" }>;
const SHORT: Record<string, string> = { "Take payment": "Pay", "Collect payment": "Pay", "Receive payment": "Pay", "Take money": "Collect", "Print agreement": "Print", "Print quote": "Print", WhatsApp: "Share", "Share statement": "Share", "Pay supplier": "Pay", "Stock history": "History", "Adjust stock": "Adjust", "Open invoice": "Invoice", "Open purchase": "Purchase", "Open customer": "Customer", "Open supplier": "Supplier", "New purchase": "Buy", "New sale": "Sell", Open: "View", Deactivate: "Stop" };
/**
 * Phones: a card's buttons (Quikpair's lists, docs/24 §4) — one line of equal, softly tinted words: at most five, the
 * rest under "More" in a sheet. Paying is the solid one, red is for what removes or cancels. `more` always goes in the sheet.
 */
export function CardRow({ items, more = [] }: { items: RowAction[]; more?: RowAction[] }) {
  const [sheet, setSheet] = useState(false);
  const all = items.filter((a): a is Act => a.kind !== "soon"), extra = more.filter((a): a is Act => a.kind !== "soon");
  const fits = extra.length === 0 && all.length <= 5;
  const row = fits ? all : all.slice(0, 4), rest = fits ? [] : [...all.slice(4), ...extra];
  if (!all.length && !rest.length) return null;
  return (
    <div className="card-acts" onClick={(e) => e.stopPropagation()}>
      {row.map((a) => <One key={a.title} a={a} look="card" />)}
      {rest.length > 0 && <button type="button" aria-haspopup="dialog" onClick={() => setSheet(true)}>More</button>}
      {sheet && (
        <BottomSheet title="More" onClose={() => setSheet(false)}>
          <div className="-mx-1 flex flex-col">{rest.map((a) => <One key={a.title} a={a} look="sheet" onPicked={() => setSheet(false)} />)}</div>
        </BottomSheet>
      )}
    </div>
  );
}
function One({ a: a0, look = "icon", onPicked }: { a: RowAction; look?: "icon" | "card" | "sheet"; onPicked?: () => void }) {
  const [open, setOpen] = useState(false); const [pending, start] = useTransition(); const router = useRouter();
  const a = a0.kind !== "soon" && a0.rowKey ? { ...a0, title: `${a0.title} (${a0.rowKey.toUpperCase()})` } : a0;
  const rk = a0.kind !== "soon" && a0.rowKey ? { "data-row-key": a0.rowKey.toLowerCase() } : {};
  if (a.kind === "soon") return <span className={`${base} cursor-not-allowed opacity-35`} title={`${a.title} — coming soon`}><Icon name={a.icon} /></span>;
  const body = look === "icon" ? <Icon name={a.icon} /> : look === "card" ? <>{a.short ?? SHORT[a0.title] ?? a0.title}</> : <><Icon name={a.icon} className={`h-[22px] w-[22px] ${a.tone === "red" ? "" : "text-accent"}`} />{a0.title}</>;
  const cls = look === "icon" ? `${base} ${TONE[a.tone ?? "brand"]}` : look === "card" ? "" : `flex h-[52px] w-full items-center gap-3.5 rounded-lg px-2 text-left text-[16px] font-medium active:bg-zebra ${a.tone === "red" ? "text-stop" : "text-ink"}`;
  if (a.kind === "button") return <button type="button" {...rk} title={a.title} onClick={() => { onPicked?.(); a.onClick(); }} data-tone={a.tone} className={cls}>{body}</button>;
  if (a.kind === "link") return <Link prefetch={false} href={a.href} {...rk} title={a.title} onClick={onPicked} data-tone={a.tone} className={cls}>{body}</Link>;
  const go = () => start(async () => { const r = await a.run(); setOpen(false); onPicked?.(); if (r.ok) { if (a.done) toast(a.done); router.refresh(); } else toast(r.error?.message ?? "Failed", "error"); });
  return (<>
    <button type="button" {...rk} title={a.title} disabled={pending} onClick={() => (a.confirm ? setOpen(true) : go())} data-tone={a.tone} className={`${cls} disabled:opacity-40`}>{body}</button>
    {a.confirm && <ConfirmDialog open={open} title={a.confirm.title} message={a.confirm.message} confirmLabel={a.confirm.label ?? "Confirm"} danger={a.confirm.danger ?? true} pending={pending} onCancel={() => setOpen(false)} onConfirm={go} />}
  </>);
}
export function ActionsHeader({ children = "Actions" }: { children?: ReactNode }) { return <span className="pr-1">{children}</span>; }
