"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { UserActiveToggle } from "@/components/settings/UserActiveToggle";
import type { usersPage } from "@/lib/services/list-actions";

type Row = Awaited<ReturnType<typeof usersPage>>["rows"][number];
export function UserTable({ initial, loadMore, sort, sortLink, selfId, canUpdate, canDeactivate, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sort: string; sortLink: string; selfId: number; canUpdate: boolean; canDeactivate: boolean; empty: React.ReactNode }) {
  const cols: Col<Row>[] = [
    { key: "n", label: "#", align: "right", className: "w-10", render: (_r, i) => <span className="text-ink-soft">{i + 1}</span> },
    { key: "name", label: "Name", sort: "name", render: (r) => <><Link prefetch={false} href={`/settings/users/${r.id}`} className="font-medium text-brand hover:underline">{r.firstName} {r.lastName}</Link>{r.id === selfId && <> <Badge tone="blue">you</Badge></>}</> },
    { key: "user", label: "Username", sort: "username", render: (r) => <span className="font-mono text-[12px]">{r.username}</span> },
    { key: "email", label: "Email", sort: "email", render: (r) => r.email ?? "—" },
    { key: "mobile", label: "Mobile", render: (r) => <span className="tabular-nums">{r.mobile ?? "—"}</span> },
    { key: "roles", label: "Roles", render: (r) => r.roles ?? <span className="text-red-700">no role</span> },
    { key: "loc", label: "Default location", render: (r) => r.defaultLocation ?? "—" },
    { key: "locs", label: "Locations", align: "right", render: (r) => Number(r.locations) },
    { key: "status", label: "Status", className: "space-x-1", render: (r) => <>{r.isActive ? <Badge tone="green">active</Badge> : <Badge tone="red">inactive</Badge>}{!r.allowLogin && <Badge tone="amber">no login</Badge>}</> },
    { key: "act", label: "", className: "w-36 !py-0.5 text-right whitespace-nowrap", render: (r) => <>{canUpdate && <Link prefetch={false} href={`/settings/users/${r.id}`} className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel">Edit</Link>}{canDeactivate && <UserActiveToggle id={r.id} active={r.isActive} disabled={r.id === selfId} />}</> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/settings/users/${r.id}`} sort={sort} sortLink={sortLink} empty={empty} />;
}
