"use client";
import Link from "next/link";
import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/shell/icons";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/toast";

/** Compact icon toolbar for grid rows (Quikpair desktop-view pattern). Items: link, action (with optional confirm), button (opens something the parent owns, e.g. a modal) or disabled placeholder. */
export type RowAction = (
  | { kind: "link"; icon: string; title: string; href: string; tone?: "brand" | "green" | "amber" | "red" }
  | { kind: "action"; icon: string; title: string; tone?: "brand" | "green" | "amber" | "red"; confirm?: { title: string; message: string; label?: string; danger?: boolean }; run: () => Promise<{ ok: boolean; error?: { message: string } }>; done?: string }
  | { kind: "button"; icon: string; title: string; tone?: "brand" | "green" | "amber" | "red"; onClick: () => void }
) & {
  /** the letter that presses it on the row the keyboard cursor is on (InfiniteTable keys), e.g. "p" */ rowKey?: string;
}
  | { kind: "soon"; icon: string; title: string };

const TONE = { brand: "hover:bg-brand-soft hover:text-brand-2", green: "hover:bg-brand-soft hover:text-accent", amber: "hover:bg-brand-soft hover:text-accent-2", red: "hover:bg-red-50 hover:text-red-700" };
const base = "inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-soft";

export function RowActions({ items }: { items: RowAction[] }) {
  return <span className="inline-flex items-center gap-0.5 whitespace-nowrap">{items.map((a, i) => <One key={i} a={a} />)}</span>;
}
function One({ a: a0 }: { a: RowAction }) {
  const [open, setOpen] = useState(false); const [pending, start] = useTransition(); const router = useRouter();
  const a = a0.kind !== "soon" && a0.rowKey ? { ...a0, title: `${a0.title} (${a0.rowKey.toUpperCase()})` } : a0;
  const rk = a0.kind !== "soon" && a0.rowKey ? { "data-row-key": a0.rowKey.toLowerCase() } : {};
  if (a.kind === "soon") return <span className={`${base} cursor-not-allowed opacity-35`} title={`${a.title} — coming soon`}><Icon name={a.icon} /></span>;
  if (a.kind === "button") return <button type="button" {...rk} title={a.title} onClick={a.onClick} className={`${base} ${TONE[a.tone ?? "brand"]}`}><Icon name={a.icon} /></button>;
  if (a.kind === "link") return <Link prefetch={false} href={a.href} {...rk} title={a.title} className={`${base} ${TONE[a.tone ?? "brand"]}`}><Icon name={a.icon} /></Link>;
  const go = () => start(async () => { const r = await a.run(); setOpen(false); if (r.ok) { if (a.done) toast(a.done); router.refresh(); } else toast(r.error?.message ?? "Failed", "error"); });
  return (<>
    <button type="button" {...rk} title={a.title} disabled={pending} onClick={() => (a.confirm ? setOpen(true) : go())} className={`${base} ${TONE[a.tone ?? "brand"]} disabled:opacity-40`}><Icon name={a.icon} /></button>
    {a.confirm && <ConfirmDialog open={open} title={a.confirm.title} message={a.confirm.message} confirmLabel={a.confirm.label ?? "Confirm"} danger={a.confirm.danger ?? true} pending={pending} onCancel={() => setOpen(false)} onConfirm={go} />}
  </>);
}
export function ActionsHeader({ children = "Actions" }: { children?: ReactNode }) { return <span className="pr-1">{children}</span>; }
