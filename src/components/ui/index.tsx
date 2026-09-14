import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

// Desktop-application primitives: compact (30px controls), flat, 3px radius, keyboard hints. Tailwind only.
const cx = (...c: Array<string | false | undefined | null>) => c.filter(Boolean).join(" ");

const BTN = "inline-flex h-[30px] items-center justify-center gap-1.5 rounded-[3px] border px-3 text-[13px] font-semibold whitespace-nowrap disabled:opacity-50 active:translate-y-px";
const VARIANTS = {
  primary: "border-accent bg-accent text-white hover:bg-[#0c6a35]",
  secondary: "border-line bg-gradient-to-b from-white to-[#f1f4f8] text-ink hover:from-[#f7f9fb] hover:to-[#e9eef4]",
  danger: "border-[#b3261e] bg-[#c62828] text-white hover:bg-[#b3261e]",
  ghost: "border-transparent text-ink hover:bg-sel",
};
export type Variant = keyof typeof VARIANTS;

export function Kbd({ children }: { children: ReactNode }) { return <span className="kbd">{children}</span>; }

export function Button({ variant = "primary", hotkey, className, children, ...p }: ComponentProps<"button"> & { variant?: Variant; hotkey?: string }) {
  return <button {...p} className={cx(BTN, VARIANTS[variant], className)}>{children}{hotkey && <Kbd>{hotkey}</Kbd>}</button>;
}
export function LinkButton({ variant = "secondary", hotkey, className, children, ...p }: ComponentProps<typeof Link> & { variant?: Variant; hotkey?: string }) {
  return <Link {...p} className={cx(BTN, VARIANTS[variant], className)}>{children}{hotkey && <Kbd>{hotkey}</Kbd>}</Link>;
}

const CTRL = "h-[30px] w-full rounded-[3px] border border-line bg-white px-2 text-[13px] text-ink focus:border-brand-2 focus:outline-none focus:ring-2 focus:ring-brand-2/25 disabled:bg-[#f1f4f8]";
export function Input(p: ComponentProps<"input">) { return <input {...p} className={cx(CTRL, p.className)} />; }
export function Textarea(p: ComponentProps<"textarea">) { return <textarea {...p} className={cx(CTRL, "h-auto py-1.5", p.className)} />; }
export function Select(p: ComponentProps<"select">) { return <select {...p} className={cx(CTRL, "pr-6", p.className)} />; }
export function Checkbox({ label, ...p }: ComponentProps<"input"> & { label: string }) {
  return <label className="flex h-[30px] items-center gap-2 text-[13px]"><input type="checkbox" {...p} className="h-4 w-4 rounded-[2px] border-line accent-brand-2" />{label}</label>;
}
export function Field({ label, error, hint, children, required }: { label: string; error?: string[]; hint?: string; children: ReactNode; required?: boolean }) {
  return (
    <label className="flex flex-col gap-0.5 text-[13px]">
      <span className="text-[12px] font-medium text-ink-soft">{label}{required && <span className="text-red-600"> *</span>}</span>
      {children}
      {hint && !error && <span className="text-[11px] text-ink-soft">{hint}</span>}
      {error && <span className="text-[11px] text-red-700">{error.join(", ")}</span>}
    </label>
  );
}
/** Group box (fieldset look). Put an <h2> as the first child for a captioned header. */
export function Card({ children, className }: { children: ReactNode; className?: string }) { return <div className={cx("gbox", className)}>{children}</div>; }

/** Window-style panel with a title bar (for side editors / dialogs). */
export function Window({ title, onCloseHref, children, className }: { title: string; onCloseHref?: string; children: ReactNode; className?: string }) {
  return (
    <section className={cx("flex flex-col rounded-[3px] border border-line bg-white shadow-[0_4px_16px_rgba(0,0,0,.10)]", className)}>
      <header className="flex h-7 items-center justify-between bg-brand px-3 text-[12.5px] font-semibold text-white">
        <span>{title}</span>
        {onCloseHref && <Link href={onCloseHref} data-hotkey="cancel" className="rounded px-1.5 hover:bg-white/20" aria-label="Close">✕</Link>}
      </header>
      <div className="p-3">{children}</div>
    </section>
  );
}

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "green" | "amber" | "red" | "blue" }) {
  const t = { neutral: "bg-[#eef1f5] text-ink-soft", green: "bg-green-100 text-green-800", amber: "bg-amber-100 text-amber-800", red: "bg-red-100 text-red-800", blue: "bg-blue-100 text-blue-800" }[tone];
  return <span className={cx("inline-flex rounded-[2px] px-1.5 py-px text-[11px] font-semibold uppercase tracking-wide", t)}>{children}</span>;
}

/** Page toolbar: title on the left, actions on the right, thin rule underneath — like a desktop form's command bar. */
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
      <div className="flex items-baseline gap-2"><h1 className="text-[17px] font-bold text-ink">{title}</h1>{subtitle && <span className="text-[12px] text-ink-soft">{subtitle}</span>}</div>
      <div className="flex gap-1.5">{actions}</div>
    </div>
  );
}
export function Toolbar({ children }: { children: ReactNode }) { return <div className="mb-2 flex flex-wrap items-center gap-1.5">{children}</div>; }

export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return <div className="rounded-[3px] border border-dashed border-line bg-white p-8 text-center"><p className="font-semibold text-ink">{title}</p>{hint && <p className="mt-1 text-[12px] text-ink-soft">{hint}</p>}{action && <div className="mt-3 flex justify-center">{action}</div>}</div>;
}
export function Alert({ tone = "error", children }: { tone?: "error" | "success" | "info"; children: ReactNode }) {
  const t = { error: "bg-red-50 text-red-800 border-red-300", success: "bg-green-50 text-green-800 border-green-300", info: "bg-blue-50 text-blue-800 border-blue-300" }[tone];
  return <div className={cx("rounded-[3px] border-l-4 border p-2 text-[13px]", t)}>{children}</div>;
}
export function Pager({ page, pages, href }: { page: number; pages: number; href: (p: number) => string }) {
  if (pages <= 1) return null;
  return (
    <div className="flex items-center justify-between border-t border-line-soft bg-[#f7f9fb] px-3 py-1 text-[12px] text-ink-soft">
      <span>Page {page} of {pages}</span>
      <div className="flex gap-1">{page > 1 && <LinkButton href={href(page - 1)} className="!h-6 !px-2 !text-[12px]">‹ Prev</LinkButton>}{page < pages && <LinkButton href={href(page + 1)} className="!h-6 !px-2 !text-[12px]">Next ›</LinkButton>}</div>
    </div>
  );
}

/** Search box with a magnifier and the F3 hint; submits the surrounding <form> via GET. */
export function SearchBox({ name = "q", defaultValue, placeholder, className, hidden }: { name?: string; defaultValue?: string; placeholder?: string; className?: string; hidden?: Record<string, string | undefined> }) {
  return (
    <div className={cx("relative", className)}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft"><path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" /></svg>
      <input name={name} defaultValue={defaultValue} placeholder={placeholder} data-hotkey="search" className={cx(CTRL, "pl-7 pr-9")} />
      <span className="kbd pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2">F3</span>
      {hidden && Object.entries(hidden).map(([k, v]) => v ? <input key={k} type="hidden" name={k} value={v} /> : null)}
    </div>
  );
}

/** Segmented quick filter (Quikpair-style) driven by URL search params. */
export function Segmented({ options, value, href }: { options: Array<{ value: string; label: string; tone?: "green" | "red" | "amber" | "blue" }>; value: string; href: (v: string) => string }) {
  const tone = { green: "text-green-800", red: "text-red-700", amber: "text-amber-700", blue: "text-blue-700" };
  return (
    <div className="inline-flex h-[30px] items-center rounded-[3px] border border-line bg-[#eef1f5] p-0.5">
      {options.map((o) => (
        <Link key={o.value} href={href(o.value)} className={cx("rounded-[2px] px-2.5 py-1 text-[12px] font-semibold", value === o.value ? cx("bg-white shadow-sm", o.tone ? tone[o.tone] : "text-brand") : "text-ink-soft hover:text-ink")}>{o.label}</Link>
      ))}
    </div>
  );
}

/** Desktop document/record header: back · title · meta · status pills · action toolbar (Quikpair DocumentTitleBar pattern). */
export function RecordHeader({ backHref, title, code, meta, pills, actions }: { backHref: string; title: ReactNode; code?: string; meta?: ReactNode; pills?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-3 rounded-[3px] border border-line bg-white">
      <div className="flex h-11 items-center gap-3 border-b border-line-soft px-3">
        <Link href={backHref} data-hotkey="cancel" className="-ml-1 rounded-[3px] p-1 text-ink-soft hover:bg-sel hover:text-ink" title="Back (Esc)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4 w-4"><path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18" /></svg></Link>
        <h1 className="truncate text-[16px] font-bold text-ink">{title}</h1>
        {code && <span className="font-mono text-[12px] text-ink-soft">{code}</span>}
        {meta && <span className="text-[12px] text-ink-soft">· {meta}</span>}
        <span className="flex-1" />
        <span className="flex gap-1">{pills}</span>
      </div>
      {actions && <div className="flex items-center gap-1 bg-[#f7f9fb] px-2 py-1">{actions}</div>}
    </div>
  );
}

/** KPI tile for dashboards. */
export function Stat({ label, value, hint, href, tone = "neutral" }: { label: string; value: ReactNode; hint?: string; href?: string; tone?: "neutral" | "green" | "amber" | "red" | "blue" }) {
  const t = { neutral: "text-ink", green: "text-green-700", amber: "text-amber-700", red: "text-red-700", blue: "text-brand-2" }[tone];
  const body = <><div className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">{label}</div><div className={cx("mt-1 text-[22px] font-bold leading-none tabular-nums", t)}>{value}</div>{hint && <div className="mt-1 text-[11.5px] text-ink-soft">{hint}</div>}</>;
  const cls = "block rounded-[3px] border border-line bg-white px-4 py-3";
  return href ? <Link href={href} className={cx(cls, "hover:border-brand-2 hover:bg-sel/40")}>{body}</Link> : <div className={cls}>{body}</div>;
}
