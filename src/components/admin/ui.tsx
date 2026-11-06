import Link from "next/link";
import type { ReactNode } from "react";
import type { SubState } from "@/lib/platform/subscription";
import { TabPending } from "./TabPending";

/** Super admin building blocks (blue and white; red only for a warning) — docs/mockups/super-admin.html. */

export function AdminHeader({ title, subtitle, actions, children }: { title: string; subtitle?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-end gap-3">
      <div className="min-w-0">
        <h1 className="text-[22px] font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-0.5 text-[13.5px] text-ink-soft">{subtitle}</p>}
      </div>
      {children}
      {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

type Tone = "blue" | "soft" | "red" | "redsoft" | "grey";
const TONES: Record<Tone, string> = {
  blue: "bg-accent text-white", soft: "bg-brand-soft text-accent-2", red: "bg-stop text-white", redsoft: "bg-stop-soft text-stop", grey: "bg-[#E3E8F0] text-ink-soft",
};
export const Pill = ({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string }) =>
  <span title={title} className={`inline-flex h-[22px] items-center whitespace-nowrap rounded-full px-2.5 text-[12px] font-semibold ${TONES[tone]}`}>{children}</span>;

const STATE: Record<SubState, [Tone, string]> = {
  active: ["blue", "Paying"], trial: ["soft", "Trial"], past_due: ["red", "Payment due"], expired: ["redsoft", "Read-only"],
  suspended: ["redsoft", "Suspended"], cancelled: ["grey", "Cancelled"], unmanaged: ["grey", "No plan"],
};
/** A business's standing in one word; "Switched off" wins over the plan. */
export function StatusPill({ state, active = true }: { state: SubState; active?: boolean }) {
  if (!active) return <Pill tone="grey">Switched off</Pill>;
  const [tone, label] = STATE[state];
  return <Pill tone={tone}>{label}</Pill>;
}

export function DataLabel({ kind, status, host }: { kind: string | null; status?: string | null; host?: string | null }) {
  if (kind === "offline") return <>Offline (PCs)</>;
  if (kind !== "cloud") return <>Main database</>;
  return (
    <>
      Own database {status && status !== "ready" && <Pill tone="redsoft">{status === "needs_attention" ? "update" : status === "provisioning" ? "setting up" : status}</Pill>}
      {host && <span className="block truncate text-[12px] text-ink-soft">{host.includes("supabase") ? `Supabase${host.includes("ap-south-1") ? " · Mumbai" : ""}` : host.replace(/:\d+$/, "")}</span>}
    </>
  );
}

/** A white box with a title row and an optional link on the right. */
export function Box({ title, link, children, className = "", pad = false }: { title?: ReactNode; link?: { href: string; label: string }; children: ReactNode; className?: string; pad?: boolean }) {
  return (
    <section className={`rounded-[10px] border border-line bg-white ${className}`}>
      {title && (
        <div className="flex items-center gap-2 px-3.5 pt-3 pb-2 text-[14.5px] font-semibold">
          {title}
          {link && <Link href={link.href} className="ml-auto text-[13px] font-medium text-accent hover:underline">{link.label}</Link>}
        </div>
      )}
      <div className={pad ? "px-3.5 pb-3.5" : ""}>{children}</div>
    </section>
  );
}

/** The row of figures under a record's header. */
export function Facts({ items }: { items: Array<{ label: string; value: ReactNode; hint?: ReactNode; bar?: number | null; tone?: "red" }> }) {
  return (
    <div className="grid grid-cols-2 overflow-hidden rounded-[10px] border border-line bg-white sm:grid-cols-3 xl:grid-cols-6">
      {items.map((f) => (
        <div key={f.label} className="border-b border-r border-line-soft px-3.5 py-3 last:border-r-0">
          <div className="text-[12.5px] text-ink-soft">{f.label}</div>
          <div className={`mt-0.5 text-[16px] font-semibold ${f.tone === "red" ? "text-stop" : ""}`}>{f.value}</div>
          {f.bar != null && <div className="mt-1.5 h-[5px] overflow-hidden rounded bg-line-soft"><i className={`block h-full rounded ${f.bar >= 1 ? "bg-stop" : "bg-accent"}`} style={{ width: `${Math.min(100, Math.round(f.bar * 100))}%` }} /></div>}
          {f.hint && <div className="mt-0.5 text-[12px] text-ink-soft">{f.hint}</div>}
        </div>
      ))}
    </div>
  );
}

/** Tabs that live in the URL (?tab=…), with an optional count. */
export function LinkTabs({ tabs, active, href }: { tabs: Array<{ key: string; label: string; count?: number | null }>; active: string; href: (key: string) => string }) {
  return (
    <div className="flex gap-0.5 overflow-x-auto">
      {tabs.map((t) => (
        <Link key={t.key} href={href(t.key)} scroll={false} className={`flex shrink-0 items-center gap-1.5 px-3 py-2.5 text-[14px] ${t.key === active ? "font-semibold text-brand shadow-[inset_0_-3px_0_var(--brand)]" : "font-medium text-ink-soft hover:text-ink"}`}>
          {t.label}{t.count != null && <i className="rounded-full bg-zebra px-1.5 text-[12px] not-italic text-ink-soft">{t.count}</i>}
          <TabPending />
        </Link>
      ))}
    </div>
  );
}

/** Segmented status filter (list tabs with counts) — links, so the filter lives in the URL. */
export function Segments({ items, active, href }: { items: Array<{ key: string; label: string; count?: number }>; active: string; href: (key: string) => string }) {
  return (
    <div className="flex overflow-x-auto rounded-lg border border-line bg-white">
      {items.map((s) => (
        <Link key={s.key} href={href(s.key)} className={`flex h-[34px] shrink-0 items-center gap-1.5 border-r border-line-soft px-3 text-[13.5px] last:border-r-0 ${s.key === active ? "bg-brand-soft font-semibold text-brand" : "text-ink-soft hover:bg-zebra"}`}>
          {s.label}{s.count != null && <span className={`text-[12px] ${s.key === active ? "text-brand" : "text-ink-soft"}`}>{s.count}</span>}
        </Link>
      ))}
    </div>
  );
}

export const Sub = ({ children, red }: { children: ReactNode; red?: boolean }) => <span className={`block text-[12px] ${red ? "text-stop" : "text-ink-soft"}`}>{children}</span>;
export const Empty = ({ children }: { children: ReactNode }) => <p className="px-3.5 py-3 text-[13px] text-ink-soft">{children}</p>;
