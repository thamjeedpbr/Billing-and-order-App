"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import type { staffPage } from "@/lib/services/hrm-actions";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { EMPLOYMENT_LABELS, STATUS_LABELS, STATUS_TONE } from "@/lib/hrm-labels";

type Row = Awaited<ReturnType<typeof staffPage>>["rows"][number];

/** docs/32 §11 — staff list: who (code, mobile), job, where, type, sign-in, papers chip. */
export function StaffTable({ initial, loadMore, sort, sortLink, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sort: string; sortLink: string; empty: React.ReactNode }) {
  const tz = useTimeZone();
  const cols: Col<Row>[] = [
    { key: "name", label: "Staff member", sort: "name", render: (r) => {
      const initials = `${r.firstName?.[0] ?? ""}${r.lastName?.[0] ?? ""}`.toUpperCase() || "?";
      return (
        <div className="flex min-w-0 items-center gap-2.5">
          <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[12.5px] font-semibold ${r.isActive ? "bg-brand-soft text-brand-2" : "bg-[#f1f3f6] text-ink-soft"}`} aria-hidden>{initials}</span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <Link prefetch={false} href={`/staff/${r.id}`} className="font-medium text-brand hover:underline">{r.firstName} {r.lastName}</Link>
              {r.status && r.status !== "active" && <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABELS[r.status]}</Badge>}
              {!r.isActive && (!r.status || r.status === "active") && <Badge tone="red">inactive</Badge>}
              {!r.inHr && <Badge tone="neutral">no HR profile</Badge>}
            </div>
            <div className="truncate text-[11.5px] text-ink-soft">
              {r.employeeCode && <span className="font-mono">{r.employeeCode}</span>}
              {r.employeeCode && r.mobile && " · "}
              {r.mobile && <a href={`tel:${r.mobile}`} className="tabular-nums hover:text-brand">{r.mobile}</a>}
            </div>
          </div>
        </div>);
    } },
    { key: "job", label: "Job", card: (r) => <div className="text-[13px] text-ink-soft">{[r.designation, r.department, r.location].filter(Boolean).join(" · ")}</div>, render: (r) => (<>
      <div className="text-[12.5px]">{r.designation ?? <span className="text-ink-soft">—</span>}</div>
      <div className="text-[11.5px] text-ink-soft">{[r.department, r.location].filter(Boolean).join(" · ")}</div>
    </>) },
    { key: "type", label: "Type", sort: "joined", card: (r) => (r.employmentType ? <div className="text-[13px] text-ink-soft">{EMPLOYMENT_LABELS[r.employmentType]}{r.joinedOn ? ` · since ${fmtDate(r.joinedOn, tz)}` : ""}</div> : null), render: (r) => (<>
      <div className="text-[12.5px]">{r.employmentType ? EMPLOYMENT_LABELS[r.employmentType] : <span className="text-ink-soft">—</span>}</div>
      <div className="text-[11.5px] text-ink-soft">{r.joinedOn ? `since ${fmtDate(r.joinedOn, tz)}` : ""}</div>
    </>) },
    { key: "papers", label: "Papers", card: (r) => (r.expired || r.due || r.missing ? <div className="flex flex-wrap gap-1">{r.expired > 0 && <Badge tone="red">{r.expired} paper{r.expired === 1 ? "" : "s"} expired</Badge>}{r.due > 0 && <Badge tone="amber">{r.due} expiring</Badge>}{r.missing > 0 && <Badge tone="amber">{r.missing} missing</Badge>}</div> : null), render: (r) => (
      <div className="flex flex-wrap gap-1">
        {r.expired > 0 && <Badge tone="red">{r.expired} expired</Badge>}
        {r.due > 0 && <Badge tone="amber">{r.due} expiring</Badge>}
        {r.missing > 0 && <Badge tone="amber">{r.missing} missing</Badge>}
        {!r.expired && !r.due && !r.missing && (r.nextExpiry ? <span className="text-[12px] text-ink-soft">✓ next {fmtDate(r.nextExpiry, tz)}</span> : <span className="text-[12px] text-ink-soft">{r.inHr ? "✓" : "—"}</span>)}
      </div>) },
    { key: "login", label: "Sign-in", className: "w-24", render: (r) => r.allowLogin ? <Badge tone="blue">signs in</Badge> : <span className="text-[12px] text-ink-soft">no</span> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/staff/${r.id}`} sort={sort} sortLink={sortLink} empty={empty} />;
}
