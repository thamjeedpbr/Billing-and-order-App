import Link from "next/link";
import { Children, Fragment, Suspense, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { Pinned } from "./Pinned";
import { SectionBack, type BackTo } from "./SectionBack";
import { ChoiceSelect } from "./ChoiceSelect";
import { ActionsSheet } from "./ActionsSheet";
import { FilterSheet, PhoneNew, type SheetItem } from "./phone";
import { PhoneBar } from "./PhoneBar";
import { PhonePageBar } from "./PhonePageBar";

// Shared primitives: 38px controls, 8px radius, blue and white, keyboard hints. Tailwind only.
const cx = (...c: Array<string | false | undefined | null>) => c.filter(Boolean).join(" ");

const BTN = "inline-flex h-[38px] items-center justify-center gap-2 rounded-lg border px-3.5 text-[14px] font-semibold whitespace-nowrap disabled:opacity-50 active:translate-y-px";
const VARIANTS = {
  primary: "border-brand bg-brand text-white hover:bg-brand-2",
  money: "border-accent bg-accent text-white hover:bg-accent-2",
  secondary: "border-line bg-white text-ink hover:bg-zebra hover:border-[#b9c6d8]",
  danger: "border-stop bg-stop text-white hover:bg-[#a61f1f]",
  ghost: "border-transparent text-accent hover:bg-sel",
};
export type Variant = keyof typeof VARIANTS;

export function Kbd({ children }: { children: ReactNode }) { return <span className="kbd">{children}</span>; }

export function Button({ variant = "primary", hotkey, className, children, ...p }: ComponentProps<"button"> & { variant?: Variant; hotkey?: string }) {
  return <button {...p} className={cx(BTN, VARIANTS[variant], className)}>{children}{hotkey && <Kbd>{hotkey}</Kbd>}</button>;
}
export function LinkButton({ variant = "secondary", hotkey, className, children, ...p }: ComponentProps<typeof Link> & { variant?: Variant; hotkey?: string }) {
  return <Link {...p} className={cx(BTN, VARIANTS[variant], className)}>{children}{hotkey && <Kbd>{hotkey}</Kbd>}</Link>;
}

// Phones: 48px tall and 16px text (big enough to tap, and iOS won't zoom into the field).
const CTRL = "h-[38px] max-sm:h-12 max-sm:text-[16px] w-full rounded-lg border border-line bg-white px-3 text-[14px] text-ink placeholder:text-[#8a97ad] hover:border-[#b9c6d8] focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/15 disabled:bg-zebra disabled:text-ink-soft";
/** Number fields open the phone's number keypad: decimals unless the step is a whole number. */
export function Input(p: ComponentProps<"input">) {
  const inputMode = p.inputMode ?? (p.type === "number" ? (p.step === "any" || String(p.step ?? "").includes(".") ? "decimal" : "numeric") : undefined);
  return <input {...p} inputMode={inputMode} className={cx(CTRL, p.className)} />;
}
export function Textarea(p: ComponentProps<"textarea">) { return <textarea {...p} className={cx(CTRL, "h-auto py-2", p.className)} />; }
/** `buttons`: on phones, 2–4 choices show as big buttons instead of a dropdown (see ChoiceSelect). */
export function Select({ buttons, ...p }: ComponentProps<"select"> & { buttons?: boolean }) {
  return buttons ? <ChoiceSelect {...p} className={cx(CTRL, "pr-6", p.className)} /> : <select {...p} className={cx(CTRL, "pr-6", p.className)} />;
}
export function Checkbox({ label, ...p }: ComponentProps<"input"> & { label: string }) {
  return <label className="flex h-[38px] items-center gap-2 text-[14px] max-sm:h-11 max-sm:text-[15px]"><input type="checkbox" {...p} className="h-4 w-4 rounded border-line accent-accent" />{label}</label>;
}
export function Field({ label, error, hint, children, required }: { label: string; error?: string[]; hint?: string; children: ReactNode; required?: boolean }) {
  return (
    <label className="flex flex-col gap-1 text-[14px]">
      <span className="text-[13.5px] font-medium text-ink-soft">{label}{required && <span className="text-stop"> *</span>}</span>
      {children}
      {hint && !error && <span className="text-[12.5px] text-ink-soft">{hint}</span>}
      {error && <span className="text-[12.5px] text-stop">{error.join(", ")}</span>}
    </label>
  );
}
/**
 * One of a row of choices (Paid now / Pay later, Cash / UPI, Customer / Supplier): the chosen one gets the blue tint
 * and inset ring. `tall` stacks a second, smaller line under the label.
 */
export function Choice({ on, onClick, children, title, tall, disabled, className }: { on: boolean; onClick: () => void; children: ReactNode; title?: string; tall?: boolean; disabled?: boolean; className?: string }) {
  return (
    <button type="button" onClick={onClick} title={title} aria-pressed={on} disabled={disabled}
      className={cx("flex min-w-0 items-center justify-center gap-1.5 rounded-lg border px-2 text-[14px] font-medium disabled:opacity-50 max-sm:min-h-11", tall ? "min-h-[52px] flex-col gap-0 py-1.5 text-center leading-tight" : "h-[38px] whitespace-nowrap",
        on ? "border-accent bg-brand-soft text-accent-2 shadow-[inset_0_0_0_1px_var(--accent)]" : "border-line bg-white text-ink hover:border-[#b9c6d8]", className)}>
      {children}
    </button>
  );
}

/** Group box (fieldset look). Put an <h2> as the first child for a captioned header. */
export function Card({ children, className }: { children: ReactNode; className?: string }) { return <div className={cx("gbox", className)}>{children}</div>; }
/** Row of large "start something" keys (Home). The first one can be `go` (filled blue). */
export function Key({ href, icon, label, hint, go, n, phone }: { /** on phones: not there, or the main key across the row */ phone?: "hide" | "first"; href: string; icon: ReactNode; label: string; hint?: string; go?: boolean; /** its number key (Home), shown on desktop */ n?: number }) {
  return <Link href={href} data-phone={phone} title={n ? `${label} (${n})` : undefined} className={cx(phone === "first" && "max-sm:order-first max-sm:col-span-2 max-sm:!border-accent max-sm:!bg-accent max-sm:!text-white max-sm:[&_*]:!text-white", "flex h-[52px] items-center gap-3 rounded-[10px] border px-4", go ? "border-accent bg-accent text-white" : "border-line bg-white text-ink hover:border-accent")}><span className={cx("shrink-0 [&>svg]:h-5 [&>svg]:w-5", go ? "text-white" : "text-brand")}>{icon}</span><span className="min-w-0 flex-1 leading-tight"><b className="block truncate text-[15px] font-semibold">{label}</b>{hint && <span className={cx("block truncate text-[13px]", go ? "text-white/80" : "text-ink-soft")}>{hint}</span>}</span>{n != null && <span className="kbd shrink-0 max-lg:hidden">{n}</span>}</Link>;
}

/**
 * Right-side slide-over for a create / edit form, driven by the URL (`?new=1` / `?edit=`): closing is a link back to
 * `closeHref`, so the backdrop, ✕ and Esc (via data-hotkey="cancel") all work without client state.
 */
export function SidePanel({ title, subtitle, closeHref, children, sheet }: { title: string; subtitle?: string; closeHref: string; children: ReactNode; /** wider, and a bottom sheet on a phone (a report's detail) */ sheet?: boolean }) {
  return (
    <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label={title}>
      <Link href={closeHref} scroll={false} aria-label="Close" tabIndex={-1} className="absolute inset-0 animate-[fade-in_.16s_ease-out] bg-slate-900/25 backdrop-blur-[1px]" />
      <aside className={cx("absolute inset-y-0 right-0 flex max-w-[94vw] animate-[slide-in_.2s_cubic-bezier(.2,.8,.2,1)] flex-col bg-white shadow-2xl",
        sheet ? "w-[500px] max-sm:inset-x-0 max-sm:top-auto max-sm:max-h-[88dvh] max-sm:w-full max-sm:max-w-none max-sm:animate-[sheet-up_.18s_ease-out] max-sm:rounded-t-[18px]" : "w-[440px]")}>
        {sheet && <div className="mx-auto mt-2 h-[5px] w-10 shrink-0 rounded-full bg-line sm:hidden" aria-hidden />}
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
      <header className="flex h-9 items-center justify-between rounded-t-md border-b border-line bg-zebra px-3 text-[14px] font-semibold text-ink">
        <span>{title}</span>
        {onCloseHref && <Link href={onCloseHref} data-hotkey="cancel" className="rounded px-1.5 text-ink-soft hover:bg-line-soft hover:text-ink" aria-label="Close">✕</Link>}
      </header>
      <div className="p-3">{children}</div>
    </section>
  );
}

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "green" | "amber" | "red" | "blue" }) {
  // Blue and white: good = filled blue, in-between = outlined blue; red only for a warning (not paid, low stock).
  const t = { neutral: "bg-zebra text-ink-soft", green: "bg-brand-soft text-accent-2", amber: "bg-white text-accent-2 ring-1 ring-inset ring-accent", red: "bg-stop-soft text-stop", blue: "bg-brand-soft text-accent-2" }[tone];
  return <span className={cx("inline-flex h-6 items-center whitespace-nowrap rounded-md px-2.5 text-[13px] font-semibold", t)}>{children}</span>;
}

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
/** The elements of a node, with fragments opened up (server components included: only props are read). */
function flat(n: ReactNode): El[] {
  return Children.toArray(n).filter((c): c is El => isValidElement(c)).flatMap((c) => (c.type === Fragment ? flat(c.props.children) : [c]));
}
const within = (n: ReactNode, hit: (e: El) => boolean): boolean => flat(n).some((e) => hit(e) || within(e.props.children, hit));

/** A list's buttons on a phone: its "new" button as the round +, the others in the ⋯ sheet. */
function phoneActions(actions: ReactNode) {
  // data-phone: "hide" = not on phones (the POS), "new" = the + there when the page's own new button is hidden
  const all = flat(actions).filter((a) => a.props["data-phone"] !== "hide");
  const main = all.find((a) => a.props["data-hotkey"] === "new" && typeof a.props.href === "string") ?? all.find((a) => a.props["data-phone"] === "new") ?? all.find((a) => a.props.variant === "primary" && typeof a.props.href === "string");
  const rest = all.filter((a) => a !== main);
  return (<>
    {main && <PhoneNew href={String(main.props.href)} label="New" />}
    {rest.length > 0 && <ActionsSheet title="More" className="grid h-10 w-9 place-items-center rounded-lg text-white active:bg-white/15">{rest}</ActionsSheet>}
  </>);
}

/** Page header: title on the left, actions on the right. Pinned to the top of the page while the grid scrolls. */
/** `tabs` sit between the title and the actions (their own full-width row on narrow screens). */
/**
 * List / report page header. `badge` sits beside the title (a report's period); `desc` is one line under it. With
 * `desc` the back link gets its own line above the title (the report layout, docs/mockups/report-view.html).
 */
export function PageHeader({ title, phoneTitle, subtitle, actions, tabs, badge, desc, back, phoneBar = true }: { title: string; /** a shorter name for the phone bar */ phoneTitle?: string; subtitle?: string; actions?: ReactNode; tabs?: ReactNode; badge?: ReactNode; desc?: ReactNode; /** overrides the section back link (see SectionBack) */ back?: BackTo | null; /** false = keep the app's own top band on phones (Home) */ phoneBar?: boolean }) {
  const hide = phoneBar ? "max-sm:hidden" : undefined; // the phone bar shows these there
  return (
    // Container query: inline only when the header itself is wide enough (a side form narrows it, not the window).
    <Pinned slot="ph" className={cx("@container sticky -top-3 z-20 -mx-3 -mt-3 mb-2 bg-app px-3 pt-3 pb-2 sm:-top-4 sm:-mx-4 sm:-mt-4 sm:px-4 sm:pt-4", phoneBar && "phone-ph max-sm:mb-0 max-sm:pt-0 max-sm:pb-2.5")}>
      {phoneBar && <PhonePageBar title={phoneTitle ?? title} sub={badge ?? undefined} back={back} right={phoneActions(actions)} />}
      {desc !== undefined && <div className={cx("-mt-1 mb-0.5 flex", phoneBar && "max-sm:hidden")}><SectionBack back={back} /></div>}
      <div className={cx("flex flex-wrap justify-between gap-2", desc !== undefined ? "items-start" : "items-center")}>
        {desc !== undefined ? (
          <div className={cx("min-w-0 flex-1", hide)}>
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1"><h1 className="text-[22px] font-semibold tracking-tight text-ink">{title}</h1>{badge}</div>
            {desc && <p className="mt-0.5 max-w-[80ch] text-[13px] text-ink-soft max-sm:hidden">{desc}</p>}
          </div>
        ) : tabs && subtitle ? (
          // With tabs beside it the line is short: the subtitle goes under the title instead of squeezing the tabs.
          <div className={cx("min-w-0 @min-[62rem]:max-w-[50%]", hide)}>
            <div className="flex min-w-0 items-baseline gap-2"><SectionBack back={back} /><h1 className="shrink-0 text-[22px] font-semibold tracking-tight text-ink">{title}</h1>{badge}</div>
            <p className="mt-0.5 text-[13px] leading-snug text-ink-soft max-sm:hidden">{subtitle}</p>
          </div>
        ) : (
          <div className={cx("flex min-w-0 items-baseline gap-2", hide)}><SectionBack back={back} /><h1 className="shrink-0 text-[22px] font-semibold tracking-tight text-ink">{title}</h1>{badge}{subtitle && <span className="min-w-0 truncate text-[13px] text-ink-soft">{subtitle}</span>}</div>
        )}
        {/* inline, the tabs keep their width (never a cut-off tab): the buttons wrap to the next line instead */}
        {tabs && <div className="phone-tabs order-last w-full min-w-0 overflow-x-auto @min-[62rem]:order-none @min-[62rem]:flex @min-[62rem]:w-auto @min-[62rem]:flex-auto @min-[62rem]:shrink-0 @min-[62rem]:justify-center">{tabs}</div>}
        {/* phones: the buttons get their own row and scroll sideways instead of pushing the page wider */}
        <div className={cx("flex gap-2", hide ?? "max-sm:-mx-3 max-sm:w-[calc(100%+1.5rem)] max-sm:overflow-x-auto max-sm:px-3 max-sm:pb-0.5 max-sm:[&>*]:shrink-0")}>{actions}</div>
      </div>
    </Pinned>
  );
}
/** Marks a toolbar's search when it isn't a plain SearchBox, so phones keep it beside the filter button. */
export function ToolbarSearch({ children }: { children: ReactNode }) { return <>{children}</>; }
const isSearchBox = (e: El) => e.type === SearchBox || e.type === ToolbarSearch || e.props["data-hotkey"] === "search";
/** The words of a node ("More filters", an <option>), without its icons. */
const words = (n: ReactNode): string => (typeof n === "string" || typeof n === "number" ? String(n) : Array.isArray(n) ? n.map(words).join("") : isValidElement(n) ? words((n as El).props.children) : "");
/** A label's own words, without the options of the field inside it. */
const labelWords = (n: ReactNode): string => (Array.isArray(n) ? n.map(labelWords).join("") : isValidElement(n) ? ((n as El).props.name || (n as El).type === "select" || (n as El).type === "option" ? "" : labelWords((n as El).props.children)) : words(n));
/** What a filter is called in the phone sheet when the toolbar doesn't say: by its URL param. */
const PARAM_LABEL: Record<string, string> = { status: "Status", state: "Status", tab: "Status", payment: "Payment", pay: "Payment", range: "Period", view: "Show", flag: "Type", type: "Type", loc: "Shop", locationId: "Shop", cat: "Category", category: "Category", brand: "Brand", grade: "Grade", days: "Days in stock", min: "Price from", max: "Price up to", from: "Date from", to: "Date to", date: "Date", due: "Due", group: "Group", user: "Staff", tech: "Technician", stars: "Stars", exp: "Expiry", filter: "Stock", login: "Sign-in", papers: "Papers", designation: "Designation", when: "When", open: "Refund", kind: "Type", show: "Show", sellerPay: "Seller payment", buyerPay: "Buyer payment" };
const paramLabel = (k: string | undefined) => (k ? PARAM_LABEL[k] ?? (k.charAt(0).toUpperCase() + k.slice(1)).replace(/_/g, " ") : "Show");
function linksItem(label: string | undefined, value: string, opts: Array<{ value: string; label: string; count?: number }>, href: (v: string) => string): SheetItem {
  const options = opts.map((o) => ({ value: o.value, label: o.count != null ? `${o.label} (${o.count})` : o.label, href: href(o.value) }));
  const q = options.slice(0, 2).map((o) => new URLSearchParams(o.href.split("?")[1] ?? ""));
  const key = q.length === 2 ? [...new Set([...q[0]!.keys(), ...q[1]!.keys()])].find((k) => q[0]!.get(k) !== q[1]!.get(k)) : undefined;
  return { k: "links", label: label ?? paramLabel(key), value, options };
}
/** Everything in a toolbar that filters, as the rows of the phone's filter sheet. */
function sheetItems(node: ReactNode, inForm = false, label?: string): SheetItem[] {
  return flat(node).flatMap((e): SheetItem[] => {
    const p = e.props as Record<string, unknown> & { children?: ReactNode };
    if (p["data-phone"] === "hide" || e.type === SearchBox || e.type === ToolbarSearch || p["data-hotkey"] === "search" || p.type === "hidden" || p.type === "submit") return [];
    if (e.type === Segmented) { const s = p as unknown as ComponentProps<typeof Segmented>; return [linksItem(s.label, s.value, s.options, s.href)]; }
    if (e.type === LinkTabs) { const t = p as unknown as ComponentProps<typeof LinkTabs>; return [linksItem(t.label, t.value, t.tabs, t.href)]; }
    if (e.type === Suspense) return sheetItems(p.fallback as ReactNode, inForm);
    if (e.type === LinkButton || (typeof p.href === "string" && typeof e.type !== "string")) {
      const text = words(p.children).trim();
      return !text || /^(clear|reset|find)$/i.test(text) || p["aria-expanded"] !== undefined ? [] : [{ k: "link", label: text, href: String(p.href), on: p.variant === "primary" }];
    }
    if (e.type === Button || e.type === "button") return [];
    const name = typeof p.name === "string" ? p.name : undefined;
    if (name) return [{ k: "field", label: (p["aria-label"] as string | undefined) ?? label ?? paramLabel(name), node: e }];
    if (e.type === "label") { // its own words are the label: "From <input>"
      const inner = sheetItems(p.children, inForm, labelWords(p.children).trim().replace(/^to$/i, "To") || undefined);
      const text = labelWords(p.children).trim();
      return inner.length === 1 && flat(p.children).some((c) => c.props.type === "checkbox") ? [{ k: "field", node: <label className="flex h-12 items-center justify-between rounded-xl border border-line px-3 text-[15.5px] font-medium">{text}{(inner[0] as { node: ReactNode }).node}</label> }] : inner;
    }
    if (p.children !== undefined) return sheetItems(p.children, inForm || e.type === "form");
    // a component of its own (a picker, a technician list): it goes in as it is
    return typeof e.type === "string" ? [] : typeof p["aria-label"] === "string" ? [{ k: "field", label: p["aria-label"], node: e }] : [{ k: "node", node: e }];
  });
}
/**
 * Filters row, pinned under the page header while a long grid scrolls. Phones (Quikpair's lists, docs/24 §4): only the
 * search box and a filter button; every filter — status tabs, periods, dates, pickers — is in the sheet it opens.
 * `filters` = extra phone-only filters, for a page that keeps some outside the toolbar.
 */
export function Toolbar({ children, filters, tabParam }: { children: ReactNode; filters?: ReactNode; /** URL param of the page's own phone tabs (Orders' stages); mark its desktop control `data-phone="hide"` */ tabParam?: string }) {
  const kids = flat(children);
  const search = kids.map((k) => isSearchBox(k) || within(k, isSearchBox));
  // the list's main choices (status, period) first, then the fields, then on/off switches
  const rank = { links: 0, node: 1, field: 1, link: 2 };
  const items = [...sheetItems(children), ...sheetItems(filters)].sort((a, b) => rank[a.k] - rank[b.k]);
  const hasSearch = search.includes(true);
  // no search box: a row of one choice, or arrows / links to move about (calendars), stays as it is
  const pack = hasSearch || (items.length > 1 && !items.some((i) => i.k === "link"));
  const chosen = items.flatMap((i) => (i.k === "links" ? i.options.filter((o) => o.value === i.value).map((o) => o.label) : [])).join(" · ");
  return (
    <Pinned slot="tb" className={cx("sticky top-[var(--ph-h,0px)] z-10 -mx-3 mb-2 flex flex-wrap items-center gap-2 bg-app px-3 pb-2 sm:-mx-4 sm:px-4", hasSearch && "tb-list max-sm:mb-0.5 max-sm:pb-2.5")}>
      <div className={cx("sm:contents", hasSearch ? "flex w-full items-center gap-2 rounded-2xl border border-line bg-white p-2 shadow-[var(--shadow)]" : "flex w-full flex-wrap items-center gap-2")}>
        {kids.map((k, i) => <div key={k.key ?? i} className={cx("sm:contents", search[i] ? "tb-search min-w-0 flex-1" : pack ? "hidden" : "min-w-0 max-w-full")}>{k}</div>)}
        {pack && items.length > 0 && <FilterSheet items={items} tabParam={tabParam} bar={hasSearch ? undefined : chosen || "Filters"} />}
      </div>
    </Pinned>
  );
}

export function EmptyState({ title, hint, action }: { title: string; hint?: ReactNode; action?: ReactNode }) {
  return <div className="rounded-[10px] border border-dashed border-line bg-white p-10 text-center"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.4} className="mx-auto mb-3 h-10 w-10 text-[#c7ccd4]"><path strokeLinecap="round" strokeLinejoin="round" d="M20.25 7.5l-.625 10.632a2.25 2.25 0 01-2.247 2.118H6.622a2.25 2.25 0 01-2.247-2.118L3.75 7.5M10 11.25h4M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125z" /></svg><p className="font-semibold text-ink">{title}</p>{hint && <p className="mt-1 text-[12px] text-ink-soft">{hint}</p>}{action && <div className="mt-3 flex justify-center">{action}</div>}</div>;
}
export function Alert({ tone = "error", children }: { tone?: "error" | "success" | "info"; children: ReactNode }) {
  const t = { error: "bg-stop-soft text-stop border-[#f3c6c6]", success: "bg-brand-soft text-accent-2 border-[#c9d9f8]", info: "bg-brand-soft text-accent-2 border-[#c9d9f8]" }[tone];
  return <div className={cx("rounded-lg border px-3 py-2 text-[14px]", t)}>{children}</div>;
}
export function Pager({ page, pages, href }: { page: number; pages: number; href: (p: number) => string }) {
  if (pages <= 1) return null;
  return (
    <div className="flex items-center justify-between border-t border-line-soft bg-zebra px-3 py-1.5 text-[13px] text-ink-soft">
      <span>Page {page} of {pages}</span>
      <div className="flex gap-1">{page > 1 && <LinkButton href={href(page - 1)} className="!h-6 !px-2 !text-[12px]">‹ Prev</LinkButton>}{page < pages && <LinkButton href={href(page + 1)} className="!h-6 !px-2 !text-[12px]">Next ›</LinkButton>}</div>
    </div>
  );
}

/** Search box with a magnifier and the F3 hint; submits the surrounding <form> via GET. */
export function SearchBox({ name = "q", defaultValue, placeholder, className, hidden }: { name?: string; defaultValue?: string; placeholder?: string; className?: string; hidden?: Record<string, string | undefined> }) {
  return (
    <div className={cx("relative", className)}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft max-sm:left-3 max-sm:h-5 max-sm:w-5"><path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" /></svg>
      <input name={name} defaultValue={defaultValue} placeholder={placeholder} data-hotkey="search" enterKeyHint="search" className={cx(CTRL, "pl-8 pr-10 max-sm:rounded-xl max-sm:pl-10 max-sm:pr-3")} />
      <span className="kbd pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-ink-soft">F3</span>
      {hidden && Object.entries(hidden).map(([k, v]) => v ? <input key={k} type="hidden" name={k} value={v} /> : null)}
    </div>
  );
}

/** Segmented quick filter (Quikpair-style) driven by URL search params. */
export function Segmented({ options, value, href, label }: { /** its name in the phone filter sheet (else from its URL param) */ label?: string; options: Array<{ value: string; label: string; tone?: "green" | "red" | "amber" | "blue"; className?: string }>; value: string; href: (v: string) => string }) {
  // Blue and white: the chosen option is a filled blue pill; a red tone is kept only for "not paid"-type options.
  const tone = { green: "bg-accent text-white", red: "bg-stop text-white", amber: "bg-brand-2 text-white", blue: "bg-brand text-white" };
  return (
    // phones: scrolls inside itself rather than widening the page
    <div aria-label={label} role={label ? "group" : undefined} className="inline-flex h-[38px] max-w-full items-center overflow-x-auto rounded-lg border border-line bg-white p-[3px]">
      {options.map((o) => (
        <Link key={o.value} href={href(o.value)} aria-current={value === o.value ? "page" : undefined} className={cx("shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-[13.5px] font-medium", o.className, value === o.value ? (o.tone ? tone[o.tone] : "bg-brand text-white") : "text-ink-soft hover:text-ink")}>{o.label}</Link>
      ))}
    </div>
  );
}

/** A row of underlined tabs driven by the URL (All / Paid / Not paid / Part paid under a list's toolbar). */
export function LinkTabs({ tabs, value, href, label }: { tabs: Array<{ value: string; label: string; count?: number }>; value: string; href: (v: string) => string; label: string }) {
  return (
    <nav aria-label={label} className="flex w-full gap-1 overflow-x-auto border-b border-line text-[14px] max-sm:-mx-3 max-sm:w-[calc(100%+1.5rem)] max-sm:gap-2 max-sm:border-0 max-sm:px-3 max-sm:[scrollbar-width:none]">
      {tabs.map((t) => (
        <Link key={t.value} href={href(t.value)} aria-current={value === t.value ? "page" : undefined}
          className={cx("-mb-px shrink-0 border-b-2 px-2.5 py-1.5 max-sm:mb-0 max-sm:flex max-sm:h-9 max-sm:items-center max-sm:rounded-full max-sm:border max-sm:px-3.5 max-sm:py-0", value === t.value ? "border-[var(--brand)] font-semibold text-ink max-sm:bg-brand max-sm:text-white" : "border-transparent font-medium text-ink-soft hover:text-ink max-sm:border-line max-sm:bg-white")}>
          {t.label}
          {t.count != null && <span className={cx("ml-1.5 rounded-full px-1.5 text-[12px] tabular-nums", value === t.value ? "bg-brand-soft text-brand" : "bg-zebra text-ink-soft")}>{t.count.toLocaleString("en-IN")}</span>}
        </Link>
      ))}
    </nav>
  );
}

/**
 * A record page's letter key for the button inside (P print, S share…): the global hotkeys click it when nothing has
 * the keyboard, and the "?" sheet lists it. Wraps without a box of its own.
 */
export function Keyed({ k, label, children }: { k: string; label: string; children: ReactNode }) {
  return <span data-key={k.toLowerCase()} data-keyhelp={`${k.toUpperCase()}|${label}`} className="contents">{children}</span>;
}
/** The line of a record page's keys under its header (desktop): what Keyed marks, said once instead of on every button. */
export function KeyLine({ keys }: { keys: Array<[string, string] | false | null | undefined> }) {
  const k = keys.filter(Boolean) as Array<[string, string]>;
  if (!k.length) return null;
  return <div className="-mt-1.5 mb-2 flex flex-wrap gap-x-3 gap-y-1 px-1 text-[12px] text-ink-soft max-lg:hidden">{k.map(([a, b]) => <span key={a}><span className="kbd">{a}</span> {b}</span>)}<span><span className="kbd">?</span> all keys</span></div>;
}

/** Desktop document/record header: back · title · meta · status pills · action toolbar (Quikpair DocumentTitleBar pattern). */
export function RecordHeader({ backHref, title, code, meta, pills, actions }: { backHref: string; title: ReactNode; code?: string; meta?: ReactNode; pills?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-3 rounded-[10px] border border-line bg-white max-sm:sticky max-sm:-top-3 max-sm:z-20 max-sm:-mx-3 max-sm:-mt-3 max-sm:rounded-none max-sm:border-0 max-sm:border-b">
      <PhoneBar back={backHref} title={title} sub={code || meta ? <>{code}{code && meta ? " · " : null}{meta}</> : undefined} right={pills && <span className="flex max-w-[42vw] gap-1 overflow-x-auto [scrollbar-width:none] [&>*]:shrink-0">{pills}</span>} />
      <div className="flex h-12 max-sm:hidden items-center gap-3 border-b border-line-soft px-3">
        <Link href={backHref} data-hotkey="cancel" className="-ml-1 rounded-md p-1 text-ink-soft hover:bg-sel hover:text-ink" title="Back (Esc)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4 w-4"><path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18" /></svg></Link>
        {/* a long title keeps at least a third of a phone's width; the pills scroll sideways rather than squeeze it to nothing */}
        <h1 className="min-w-[34%] truncate text-[18px] font-semibold tracking-tight text-ink">{title}</h1>
        {code && <span className="text-[13px] text-ink-soft max-sm:hidden">{code}</span>}
        {meta && <span className="text-[13px] text-ink-soft max-sm:hidden">{meta}</span>}
        <span className="flex-1" />
        <span className="flex min-w-0 gap-1 overflow-x-auto [&>*]:shrink-0">{pills}</span>
      </div>
      {/* phones: the action buttons scroll sideways in one row instead of wrapping into a tall block */}
      {actions && <div className="flex items-center gap-1.5 rounded-b-[10px] bg-zebra px-2 py-2 max-sm:overflow-x-auto max-sm:rounded-none max-sm:bg-white max-sm:px-3 max-sm:[scrollbar-width:none] max-sm:[&>*]:shrink-0">{actions}</div>}
    </div>
  );
}

/** KPI tile for dashboards. */
export function Stat({ label, value, hint, href, tone = "neutral", slim }: { label: string; value: ReactNode; hint?: string; href?: string; tone?: "neutral" | "green" | "amber" | "red" | "blue"; slim?: boolean }) {
  // Blue and white: a figure that needs attention is blue (owed) or red (low); everything else is ink.
  const t = { neutral: "text-ink", green: "text-ink", amber: "text-accent", red: "text-stop", blue: "text-accent" }[tone];
  if (slim) {
    // lists: one line (label · figure · note), so the grid starts higher (docs/mockups/ui-polish.html)
    const sb = <><span className="max-w-[60%] shrink-0 truncate text-[13px] text-ink-soft max-sm:max-w-full max-sm:text-[12px]" title={label}>{label}</span><span className={cx("ml-auto text-[17px] font-semibold tabular-nums tracking-tight max-sm:ml-0 max-sm:text-[16px]", t)}>{value}</span>{hint && <span className="min-w-0 truncate text-[12.5px] text-ink-soft max-xl:hidden" title={hint}>{hint}</span>}</>;
    const sc = "flex min-w-0 items-baseline gap-2 rounded-[10px] border border-line bg-white px-3 py-1.5 max-sm:flex-col max-sm:gap-0";
    return href ? <Link href={href} className={cx(sc, "hover:border-accent")}>{sb}</Link> : <div className={sc}>{sb}</div>;
  }
  // phones: a compact tile, so a row of them fits in the strip (see STAT_STRIP)
  const body = <><div className="text-[13.5px] text-ink-soft max-sm:text-[12px]">{label}</div><div className={cx("mt-0.5 text-[26px] font-semibold leading-tight tracking-tight tabular-nums max-sm:text-[18px]", t)}>{value}</div>{hint && <div className="mt-0.5 text-[13px] text-ink-soft max-sm:text-[11.5px]">{hint}</div>}</>;
  const cls = "block rounded-[10px] border border-line bg-white px-3.5 py-2.5 max-sm:px-3 max-sm:py-2";
  return href ? <Link href={href} className={cx(cls, "hover:border-accent")}>{body}</Link> : <div className={cls}>{body}</div>;
}

/** Classes for a row of `Stat` tiles: a grid on bigger screens, one row that scrolls sideways on phones (docs/24 §4). */
export const STAT_STRIP = "stat-strip max-sm:!grid max-sm:!grid-cols-2 max-sm:!gap-2 max-sm:[&>*]:min-w-0";

/** Sortable column header. `sort` is the current "col" or "-col"; href builds the link for the next state. */
export function SortTh({ col, label, sort, href, className }: { col: string; label: string; sort: string; href: (s: string) => string; className?: string }) {
  const active = sort === col || sort === `-${col}`; const desc = sort === `-${col}`;
  return <th className={className}><Link href={href(active && !desc ? `-${col}` : col)} className={active ? "!text-brand-2" : ""}>{label}<span className={active ? "" : "opacity-30"}>{active && desc ? "▼" : "▲"}</span></Link></th>;
}

/** Skeletons for streamed sections (Suspense fallbacks). */
export function TableSkeleton({ rows = 8, cols = 6 }: { rows?: number; cols?: number }) {
  return (
    <div className="animate-pulse overflow-hidden rounded-[10px] border border-line bg-white">
      <div className="flex gap-4 border-b border-line bg-zebra px-3 py-2">{Array.from({ length: cols }).map((_, i) => <div key={i} className="h-3 flex-1 rounded bg-line-soft" />)}</div>
      {Array.from({ length: rows }).map((_, i) => <div key={i} className="flex gap-4 border-b border-line-soft px-3 py-2.5 last:border-0">{Array.from({ length: cols }).map((_, j) => <div key={j} className={cx("h-3 flex-1 rounded bg-line-soft", j === 1 && "flex-[2]")} />)}</div>)}
    </div>
  );
}
export function StatsSkeleton({ n = 3, slim }: { n?: number; slim?: boolean }) {
  return <div className={cx("grid animate-pulse", slim ? "mb-2 gap-2" : "mb-3 gap-3", n === 4 ? "grid-cols-2 lg:grid-cols-4" : "grid-cols-3", STAT_STRIP)}>{Array.from({ length: n }).map((_, i) => <div key={i} className={cx("rounded-[10px] border border-line bg-white", slim ? "h-[38px] max-sm:h-[52px]" : "h-[82px] max-sm:h-[62px]")} />)}</div>;
}
