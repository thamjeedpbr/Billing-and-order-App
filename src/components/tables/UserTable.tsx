"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { UserActiveToggle } from "@/components/settings/UserActiveToggle";
import { UserSignOutButton } from "@/components/settings/UserSignOut";
import type { usersPage } from "@/lib/services/list-actions";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";

type Row = Awaited<ReturnType<typeof usersPage>>["rows"][number];

/**
 * Users in the list style: who (initials, name and badges; @username · mobile · email underneath), roles as badges,
 * where they work (default location; how many underneath), last sign-in, actions.
 */
export function UserTable({ initial, loadMore, sort, sortLink, selfId, canUpdate, canDeactivate, canSignOut = false, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sort: string; sortLink: string; selfId: number; canUpdate: boolean; canDeactivate: boolean; canSignOut?: boolean; empty: React.ReactNode }) {
  const tz = useTimeZone();
  const cols: Col<Row>[] = [
    { key: "name", label: "Staff member", sort: "name", render: (r) => {
      const initials = `${r.firstName?.[0] ?? ""}${r.lastName?.[0] ?? ""}`.toUpperCase() || "?";
      const phone = r.mobile && r.mobile !== "0000000000" ? r.mobile : null;
      return (
        <div className="flex min-w-0 items-center gap-2.5">
          <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[12.5px] font-semibold ${r.isActive ? "bg-brand-soft text-brand-2" : "bg-[#f1f3f6] text-ink-soft"}`} aria-hidden>{initials}</span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <Link prefetch={false} href={`/settings/users/${r.id}`} className="font-medium text-brand hover:underline">{r.firstName} {r.lastName}</Link>
              {r.id === selfId && <Badge tone="blue">you</Badge>}
              {!r.isActive && <Badge tone="red">inactive</Badge>}
              {!r.allowLogin && <Badge tone="neutral">no sign-in</Badge>}
            </div>
            <div className="truncate text-[11.5px] text-ink-soft">
              {r.allowLogin && <span className="font-mono">@{r.username}{(phone || r.email) && " · "}</span>}
              {phone && <><a href={`tel:${phone}`} className="tabular-nums hover:text-brand">{phone}</a></>}
              {r.email && <>{phone && " · "}{r.email}</>}
            </div>
          </div>
        </div>);
    } },
    { key: "roles", label: "Role", render: (r) => !r.allowLogin ? <span className="text-[12px] text-ink-soft">—</span> : r.roles
      ? <div className="flex flex-wrap gap-1">{r.roles.split(", ").map((x) => <Badge key={x} tone={x === "Admin" ? "blue" : "neutral"}>{x}</Badge>)}</div>
      : <Badge tone="red">no role</Badge> },
    { key: "loc", label: "Location", render: (r) => { const n = Number(r.locations); return (<>
      <div className="text-[12.5px]">{r.defaultLocation ?? <span className="text-ink-soft">—</span>}</div>
      <div className="text-[11.5px] text-ink-soft">{n === 0 ? "no location access" : n === 1 ? "1 location" : `${n} locations`}</div>
    </>); } },
    { key: "login", label: "Last sign-in", render: (r) => !r.allowLogin ? <span className="text-[12.5px] text-ink-soft">—</span> : r.lastLoginAt
      ? <span className="whitespace-nowrap text-[12.5px] tabular-nums">{fmtDateTime(r.lastLoginAt, tz)}</span>
      : <span className="text-[12.5px] text-ink-soft">never</span> },
    { key: "act", label: "Actions", className: "w-52 !py-0.5 text-right whitespace-nowrap", render: (r) => <>{canUpdate && <Link prefetch={false} href={`/settings/users/${r.id}`} className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel">Edit</Link>}{canSignOut && r.id !== selfId && r.isActive && r.allowLogin && <UserSignOutButton id={r.id} name={`${r.firstName} ${r.lastName ?? ""}`.trim()} />}{canDeactivate && <UserActiveToggle id={r.id} active={r.isActive} disabled={r.id === selfId} />}</> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/settings/users/${r.id}`} sort={sort} sortLink={sortLink} empty={empty} />;
}
