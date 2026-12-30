import type { ReactNode } from "react";

/** A titled white box of setting rows (Order alerts). */
export function Rows({ title, children }: { title?: string; children: ReactNode }) {
  return <section className="mb-4">{title && <h2 className="mb-1.5 px-1 text-[13.5px] font-semibold text-ink-soft">{title}</h2>}<div className="rounded-xl border border-line bg-white px-3.5 [&>*:last-child]:border-0">{children}</div></section>;
}
/** One row: what it is, a line under it, and its control on the right. As a `label` the whole row is the target. */
export function Row({ label, hint, red, children, as: As = "div" }: { label: ReactNode; hint?: ReactNode; red?: boolean; children?: ReactNode; as?: "div" | "label" }) {
  return <As className="flex min-h-[52px] items-center gap-3 border-b border-line-soft py-2"><span className="min-w-0 flex-1 text-[15px] leading-snug">{label}{hint && <span className={`block text-[13px] ${red ? "text-stop" : "text-ink-soft"}`}>{hint}</span>}</span>{children}</As>;
}
export function Radio({ name, checked, onChange, label }: { name: string; checked: boolean; onChange: () => void; label?: string }) {
  return <input type="radio" name={name} checked={checked} onChange={onChange} aria-label={label} className="h-[22px] w-[22px] shrink-0 accent-[var(--accent)]" />;
}
