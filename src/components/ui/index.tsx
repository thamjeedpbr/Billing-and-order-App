import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

// Desktop-application primitives: compact (30px controls), flat, 3px radius, keyboard hints. Tailwind only.
const cx = (...c: Array<string | false | undefined | null>) => c.filter(Boolean).join(" ");

const BTN = "inline-flex h-[30px] items-center justify-center gap-1.5 rounded-md border px-3 text-[13px] font-semibold whitespace-nowrap shadow-[0_1px_1px_rgba(16,24,40,.05)] disabled:opacity-50 disabled:shadow-none active:translate-y-px";
const VARIANTS = {
  primary: "border-brand-2 bg-brand text-white hover:bg-brand-2",
  money: "border-[#166534] bg-accent text-white hover:bg-[#166534]",
  secondary: "border-line bg-white text-ink hover:bg-zebra hover:border-[#c7ccd4]",
  danger: "border-[#b91c1c] bg-[#dc2626] text-white hover:bg-[#b91c1c]",
  ghost: "border-transparent text-ink shadow-none hover:bg-sel",
};
export type Variant = keyof typeof VARIANTS;

export function Kbd({ children }: { children: ReactNode }) { return <span className="kbd">{children}</span>; }

export function Button({ variant = "primary", hotkey, className, children, ...p }: ComponentProps<"button"> & { variant?: Variant; hotkey?: string }) {
  return <button {...p} className={cx(BTN, VARIANTS[variant], className)}>{children}{hotkey && <Kbd>{hotkey}</Kbd>}</button>;
}
export function LinkButton({ variant = "secondary", hotkey, className, children, ...p }: ComponentProps<typeof Link> & { variant?: Variant; hotkey?: string }) {
  return <Link {...p} className={cx(BTN, VARIANTS[variant], className)}>{children}{hotkey && <Kbd>{hotkey}</Kbd>}</Link>;
}

const CTRL = "h-[30px] w-full rounded-md border border-line bg-white px-2.5 text-[13px] text-ink shadow-[inset_0_1px_1px_rgba(16,24,40,.04)] placeholder:text-[#9ca3af] hover:border-[#c7ccd4] focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20 disabled:bg-zebra disabled:text-ink-soft";
export function Input(p: ComponentProps<"input">) { return <input {...p} className={cx(CTRL, p.className)} />; }
export function Textarea(p: ComponentProps<"textarea">) { return <textarea {...p} className={cx(CTRL, "h-auto py-1.5", p.className)} />; }
export function Select(p: ComponentProps<"select">) { return <select {...p} className={cx(CTRL, "pr-6", p.className)} />; }
export function Checkbox({ label, ...p }: ComponentProps<"input"> & { label: string }) {
  return <label className="flex h-[30px] items-center gap-2 text-[13px]"><input type="checkbox" {...p} className="h-4 w-4 rounded border-line accent-brand" />{label}</label>;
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

/**
 * Right-side slide-over for a create / edit form, driven by the URL (`?new=1` / `?edit=`): closing is a link back to
 * `closeHref`, so the backdrop, ✕ and Esc (via data-hotkey="cancel") all work without client state.
 */
export function SidePanel({ title, subtitle, closeHref, children }: { title: string; subtitle?: string; closeHref: string; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label={title}>
      <Link href={closeHref} scroll={false} aria-label="Close" tabIndex={-1} className="absolute inset-0 animate-[fade-in_.16s_ease-out] bg-slate-900/25 backdrop-blur-[1px]" />
      <aside className="absolute inset-y-0 right-0 flex w-[440px] max-w-[94vw] animate-[slide-in_.2s_cubic-bezier(.2,.8,.2,1)] flex-col bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-line-soft px-5 pt-4 pb-3">
          <div className="min-w-0">
            <h2 className="truncate text-[16px] font-semibold tracking-tight text-ink">{title}</h2>
            {subtitle && <p className="text-[12px] text-ink-soft">{subtitle}</p>}
          </div>
          <Link href={closeHref} scroll={false} data-hotkey="cancel" aria-label="Close" className="-mr-2 flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[15px] text-ink-soft hover:bg-zebra hover:text-ink">✕</Link>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </aside>
    </div>
  );
}

/** Window-style panel with a title bar (for side editors / dialogs). */
export function Window({ title, onCloseHref, children, className }: { title: string; onCloseHref?: string; children: ReactNode; className?: string }) {
  return (
    <section className={cx("flex flex-col rounded-md border border-line bg-white shadow-[0_8px_24px_rgba(16,24,40,.12)]", className)}>
      <header className="flex h-8 items-center justify-between rounded-t-md border-b border-line bg-zebra px-3 text-[12.5px] font-semibold text-ink">
        <span>{title}</span>
        {onCloseHref && <Link href={onCloseHref} data-hotkey="cancel" className="rounded px-1.5 text-ink-soft hover:bg-line-soft hover:text-ink" aria-label="Close">✕</Link>}
      </header>
      <div className="p-3">{children}</div>
    </section>
  );
}

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "green" | "amber" | "red" | "blue" }) {
  const t = { neutral: "bg-[#f1f3f6] text-ink-soft ring-[#e3e6eb]", green: "bg-green-50 text-green-700 ring-green-200", amber: "bg-amber-50 text-amber-700 ring-amber-200", red: "bg-red-50 text-red-700 ring-red-200", blue: "bg-brand-soft text-brand-2 ring-[#cdd9ff]" }[tone];
  return <span className={cx("inline-flex items-center gap-1 rounded-full px-2 py-px text-[11px] font-semibold ring-1 ring-inset", t)}><span className="h-1.5 w-1.5 rounded-full bg-current opacity-70" />{children}</span>;
}

/** Page toolbar: title on the left, actions on the right, thin rule underneath — like a desktop form's command bar. */
/** `tabs` sit between the title and the actions (their own full-width row on narrow screens). */
export function PageHeader({ title, subtitle, actions, tabs }: { title: string; subtitle?: string; actions?: ReactNode; tabs?: ReactNode }) {
  return (
    // Container query: inline only when the header itself is wide enough (a side form narrows it, not the window).
    <div className="@container mb-3 border-b border-line pb-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex shrink-0 items-baseline gap-2"><h1 className="text-[18px] font-semibold tracking-tight text-ink">{title}</h1>{subtitle && <span className="text-[12px] text-ink-soft">{subtitle}</span>}</div>
        {tabs && <div className="order-last w-full min-w-0 overflow-x-auto @min-[62rem]:order-none @min-[62rem]:flex @min-[62rem]:w-auto @min-[62rem]:flex-1 @min-[62rem]:justify-center">{tabs}</div>}
        <div className="flex gap-1.5">{actions}</div>
      </div>
    </div>
  );
}
/** Sticky under the page header while a long grid scrolls (Quikpair floating search bar). */
export function Toolbar({ children }: { children: ReactNode }) { return <div className="sticky top-0 z-10 -mx-1 mb-2 flex flex-wrap items-center gap-1.5 rounded-md border border-line/60 bg-app/85 px-1 py-1 backdrop-blur">{children}</div>; }

export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return <div className="rounded-md border border-dashed border-line bg-white p-10 text-center"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.4} className="mx-auto mb-3 h-10 w-10 text-[#c7ccd4]"><path strokeLinecap="round" strokeLinejoin="round" d="M20.25 7.5l-.625 10.632a2.25 2.25 0 01-2.247 2.118H6.622a2.25 2.25 0 01-2.247-2.118L3.75 7.5M10 11.25h4M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125z" /></svg><p className="font-semibold text-ink">{title}</p>{hint && <p className="mt-1 text-[12px] text-ink-soft">{hint}</p>}{action && <div className="mt-3 flex justify-center">{action}</div>}</div>;
}
export function Alert({ tone = "error", children }: { tone?: "error" | "success" | "info"; children: ReactNode }) {
  const t = { error: "bg-red-50 text-red-800 border-red-200", success: "bg-green-50 text-green-700 border-green-200", info: "bg-brand-soft text-brand-2 border-[#cdd9ff]" }[tone];
  return <div className={cx("rounded-md border px-3 py-2 text-[13px]", t)}>{children}</div>;
}
export function Pager({ page, pages, href }: { page: number; pages: number; href: (p: number) => string }) {
  if (pages <= 1) return null;
  return (
    <div className="flex items-center justify-between border-t border-line-soft bg-zebra px-3 py-1.5 text-[12px] text-ink-soft">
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
      <span className="kbd pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 opacity-70">F3</span>
      {hidden && Object.entries(hidden).map(([k, v]) => v ? <input key={k} type="hidden" name={k} value={v} /> : null)}
    </div>
  );
}

/** Segmented quick filter (Quikpair-style) driven by URL search params. */
export function Segmented({ options, value, href }: { options: Array<{ value: string; label: string; tone?: "green" | "red" | "amber" | "blue" }>; value: string; href: (v: string) => string }) {
  const tone = { green: "text-green-700", red: "text-red-700", amber: "text-amber-700", blue: "text-blue-700" };
  return (
    <div className="inline-flex h-[30px] items-center rounded-md border border-line bg-[#eef1f5] p-0.5">
      {options.map((o) => (
        <Link key={o.value} href={href(o.value)} className={cx("rounded px-2.5 py-1 text-[12px] font-semibold", value === o.value ? cx("bg-white shadow-sm", o.tone ? tone[o.tone] : "text-brand-2") : "text-ink-soft hover:text-ink")}>{o.label}</Link>
      ))}
    </div>
  );
}

/** Desktop document/record header: back · title · meta · status pills · action toolbar (Quikpair DocumentTitleBar pattern). */
export function RecordHeader({ backHref, title, code, meta, pills, actions }: { backHref: string; title: ReactNode; code?: string; meta?: ReactNode; pills?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-3 rounded-md border border-line bg-white shadow-[var(--shadow)]">
      <div className="flex h-11 items-center gap-3 border-b border-line-soft px-3">
        <Link href={backHref} data-hotkey="cancel" className="-ml-1 rounded-md p-1 text-ink-soft hover:bg-sel hover:text-ink" title="Back (Esc)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4 w-4"><path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18" /></svg></Link>
        <h1 className="truncate text-[16px] font-semibold tracking-tight text-ink">{title}</h1>
        {code && <span className="font-mono text-[12px] text-ink-soft">{code}</span>}
        {meta && <span className="text-[12px] text-ink-soft">· {meta}</span>}
        <span className="flex-1" />
        <span className="flex gap-1">{pills}</span>
      </div>
      {actions && <div className="flex items-center gap-1 rounded-b-md bg-zebra px-2 py-1.5">{actions}</div>}
    </div>
  );
}

/** KPI tile for dashboards. */
export function Stat({ label, value, hint, href, tone = "neutral" }: { label: string; value: ReactNode; hint?: string; href?: string; tone?: "neutral" | "green" | "amber" | "red" | "blue" }) {
  const t = { neutral: "text-ink", green: "text-green-700", amber: "text-amber-700", red: "text-red-700", blue: "text-brand-2" }[tone];
  const body = <><div className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">{label}</div><div className={cx("mt-1 text-[22px] font-bold leading-none tabular-nums", t)}>{value}</div>{hint && <div className="mt-1 text-[11.5px] text-ink-soft">{hint}</div>}</>;
  const cls = "block rounded-md border border-line bg-white px-4 py-3 shadow-[var(--shadow)]";
  return href ? <Link href={href} className={cx(cls, "hover:border-brand-2 hover:bg-sel/40")}>{body}</Link> : <div className={cls}>{body}</div>;
}

/** Sortable column header. `sort` is the current "col" or "-col"; href builds the link for the next state. */
export function SortTh({ col, label, sort, href, className }: { col: string; label: string; sort: string; href: (s: string) => string; className?: string }) {
  const active = sort === col || sort === `-${col}`; const desc = sort === `-${col}`;
  return <th className={className}><Link href={href(active && !desc ? `-${col}` : col)} className={active ? "!text-brand-2" : ""}>{label}<span className={active ? "" : "opacity-30"}>{active && desc ? "▼" : "▲"}</span></Link></th>;
}

/** Skeletons for streamed sections (Suspense fallbacks). */
export function TableSkeleton({ rows = 8, cols = 6 }: { rows?: number; cols?: number }) {
  return (
    <div className="animate-pulse overflow-hidden rounded-md border border-line bg-white">
      <div className="flex gap-4 border-b border-line bg-zebra px-3 py-2">{Array.from({ length: cols }).map((_, i) => <div key={i} className="h-3 flex-1 rounded bg-line-soft" />)}</div>
      {Array.from({ length: rows }).map((_, i) => <div key={i} className="flex gap-4 border-b border-line-soft px-3 py-2.5 last:border-0">{Array.from({ length: cols }).map((_, j) => <div key={j} className={cx("h-3 flex-1 rounded bg-line-soft", j === 1 && "flex-[2]")} />)}</div>)}
    </div>
  );
}
export function StatsSkeleton({ n = 3 }: { n?: number }) {
  return <div className={cx("mb-3 grid gap-3 animate-pulse", n === 4 ? "grid-cols-2 lg:grid-cols-4" : "grid-cols-3")}>{Array.from({ length: n }).map((_, i) => <div key={i} className="h-[74px] rounded-md border border-line bg-white" />)}</div>;
}
