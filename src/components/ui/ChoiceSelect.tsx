"use client";
import { Children, isValidElement, useRef, useState, type ComponentProps, type ReactNode } from "react";

type Opt = { value: string; label: ReactNode };
type OptionEl = { value?: string | number; children?: ReactNode; "data-short"?: string };

/**
 * A native <select> that shows as big buttons on phones when there are only 2–4 choices (kg · Piece · Pack).
 * The select stays in the form (name, required, onChange all work); the buttons set its value and fire "change".
 * An empty "Choose…" option is left out of the buttons when the select is required. `data-short` on an
 * <option> gives a shorter button label.
 */
export function ChoiceSelect({ className, ...p }: ComponentProps<"select">) {
  const ref = useRef<HTMLSelectElement>(null);
  const [own, setOwn] = useState(String(p.defaultValue ?? ""));
  const all: Opt[] = Children.toArray(p.children).flatMap((c) =>
    isValidElement<OptionEl>(c) && c.type === "option" ? [{ value: String(c.props.value ?? ""), label: c.props["data-short"] ?? c.props.children }] : []);
  const opts = p.required ? all.filter((o) => o.value !== "") : all;
  const wanted = p.value !== undefined ? String(p.value) : own;
  const value = all.some((o) => o.value === wanted) ? wanted : (all[0]?.value ?? ""); // like the browser: no match → first option
  const select = <select {...p} ref={ref} onChange={(e) => { setOwn(e.target.value); p.onChange?.(e); }} className={className} />;
  if (opts.length < 2 || opts.length > 4) return select;
  const pick = (v: string) => {
    const el = ref.current; if (!el || el.value === v) return;
    // the native setter + a bubbling "change" reaches React's onChange for controlled and uncontrolled selects alike
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(el, v);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  return (
    <>
      <span className="max-sm:sr-only">{select}</span>
      <span role="radiogroup" className="flex gap-2 sm:hidden">
        {opts.map((o) => {
          const on = o.value === value;
          return (
            <button key={o.value} type="button" role="radio" aria-checked={on} disabled={p.disabled} onClick={() => pick(o.value)}
              className={`h-12 min-w-0 flex-1 truncate rounded-lg border px-2 text-[15px] ${on ? "border-2 border-accent bg-brand-soft font-semibold text-accent" : "border-line bg-white font-medium text-ink"} disabled:opacity-50`}>
              {o.label}
            </button>
          );
        })}
      </span>
    </>
  );
}
