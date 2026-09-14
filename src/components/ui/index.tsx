import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

// Small, tablet-friendly primitives (≥44px targets). Tailwind only; no runtime deps.
const cx = (...c: Array<string | false | undefined | null>) => c.filter(Boolean).join(" ");

export function Button({ variant = "primary", className, ...p }: ComponentProps<"button"> & { variant?: "primary" | "secondary" | "danger" | "ghost" }) {
  const v = {
    primary: "bg-green-700 text-white hover:bg-green-800",
    secondary: "border border-stone-300 bg-white text-stone-800 hover:bg-stone-50",
    danger: "bg-red-700 text-white hover:bg-red-800",
    ghost: "text-stone-700 hover:bg-stone-100",
  }[variant];
  return <button {...p} className={cx("inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold disabled:opacity-50", v, className)} />;
}
export function LinkButton({ variant = "secondary", className, ...p }: ComponentProps<typeof Link> & { variant?: "primary" | "secondary" | "ghost" }) {
  const v = { primary: "bg-green-700 text-white hover:bg-green-800", secondary: "border border-stone-300 bg-white text-stone-800 hover:bg-stone-50", ghost: "text-stone-700 hover:bg-stone-100" }[variant];
  return <Link {...p} className={cx("inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold", v, className)} />;
}
export function Input(p: ComponentProps<"input">) {
  return <input {...p} className={cx("min-h-11 w-full rounded-lg border border-stone-300 bg-white px-3 text-base text-stone-900 focus:border-green-700 focus:outline-none focus:ring-2 focus:ring-green-700/20", p.className)} />;
}
export function Textarea(p: ComponentProps<"textarea">) {
  return <textarea {...p} className={cx("w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-base focus:border-green-700 focus:outline-none", p.className)} />;
}
export function Select(p: ComponentProps<"select">) {
  return <select {...p} className={cx("min-h-11 w-full rounded-lg border border-stone-300 bg-white px-3 text-base focus:border-green-700 focus:outline-none", p.className)} />;
}
export function Checkbox({ label, ...p }: ComponentProps<"input"> & { label: string }) {
  return <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" {...p} className="h-5 w-5 rounded border-stone-300 accent-green-700" />{label}</label>;
}
export function Field({ label, error, hint, children, required }: { label: string; error?: string[]; hint?: string; children: ReactNode; required?: boolean }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium text-stone-700">{label}{required && <span className="text-red-600"> *</span>}</span>
      {children}
      {hint && !error && <span className="text-xs text-stone-500">{hint}</span>}
      {error && <span className="text-xs text-red-700">{error.join(", ")}</span>}
    </label>
  );
}
export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("rounded-xl border border-stone-200 bg-white p-5", className)}>{children}</div>;
}
export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "green" | "amber" | "red" | "blue" }) {
  const t = { neutral: "bg-stone-100 text-stone-700", green: "bg-green-100 text-green-800", amber: "bg-amber-100 text-amber-800", red: "bg-red-100 text-red-800", blue: "bg-blue-100 text-blue-800" }[tone];
  return <span className={cx("inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold", t)}>{children}</span>;
}
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-2xl font-bold text-stone-900">{title}</h1>{subtitle && <p className="text-sm text-stone-500">{subtitle}</p>}</div>
      <div className="flex gap-2">{actions}</div>
    </div>
  );
}
export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return <div className="rounded-xl border border-dashed border-stone-300 p-10 text-center"><p className="font-semibold text-stone-800">{title}</p>{hint && <p className="mt-1 text-sm text-stone-500">{hint}</p>}{action && <div className="mt-4 flex justify-center">{action}</div>}</div>;
}
export function Alert({ tone = "error", children }: { tone?: "error" | "success" | "info"; children: ReactNode }) {
  const t = { error: "bg-red-50 text-red-800 border-red-200", success: "bg-green-50 text-green-800 border-green-200", info: "bg-blue-50 text-blue-800 border-blue-200" }[tone];
  return <div className={cx("rounded-lg border p-3 text-sm", t)}>{children}</div>;
}
