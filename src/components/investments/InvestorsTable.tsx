"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import type { InvestorRow } from "@/lib/services/investors";

/** modules/investments.md — investors: who, wallet, locked for investments, free to spend, default profit %. */
export function InvestorsTable({ initial, loadMore, sort, sortLink, empty, sym }: { initial: Page<InvestorRow>; loadMore: (page: number) => Promise<{ rows: InvestorRow[]; total: number }>; sort: string; sortLink: string; empty: React.ReactNode; sym: string }) {
  const cols: Col<InvestorRow>[] = [
    { key: "name", label: "Investor", sort: "name", render: (r) => (<>
      <div className="flex items-center gap-1.5">
        <Link prefetch={false} href={`/investments/investors/${r.id}`} className="font-medium text-brand hover:underline">{r.name}</Link>
        {r.status === "paused" && <Badge tone="amber">paused</Badge>}
      </div>
      <div className="text-[11.5px] tabular-nums text-ink-soft">{r.mobile}</div>
    </>) },
    { key: "share", label: "Profit share", className: "num w-28", render: (r) => <span className="tabular-nums">{Number(r.defaultSharePct)}%</span> },
    { key: "wallet", label: "Wallet", sort: "wallet", className: "num", render: (r) => <span className="tabular-nums">{fmt(r.wallet, sym)}</span> },
    { key: "locked", label: "Locked", sort: "locked", className: "num", render: (r) => <span className={`tabular-nums ${Number(r.locked) > 0 ? "font-semibold text-accent-2" : "text-ink-soft"}`}>{fmt(r.locked, sym)}</span> },
    { key: "invested", label: "In deals", className: "num", render: (r) => <span className={`tabular-nums ${Number(r.invested) > 0 ? "" : "text-ink-soft"}`}>{fmt(r.invested, sym)}</span> },
    { key: "free", label: "Free to spend", className: "num", render: (r) => <span className="tabular-nums">{fmt(r.free, sym)}</span> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/investments/investors/${r.id}`} sort={sort} sortLink={sortLink} empty={empty} />;
}
