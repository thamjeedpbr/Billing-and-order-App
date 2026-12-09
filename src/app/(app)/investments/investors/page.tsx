import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { investorTotals, listInvestors, type InvestorListQuery } from "@/lib/services/investors";
import { investorsPage } from "@/lib/services/investor-actions";
import { Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, Stat, STAT_STRIP, StatsSkeleton, TableSkeleton, Toolbar } from "@/components/ui";
import { InvestorsTable } from "@/components/investments/InvestorsTable";
import { AddInvestorButton } from "@/components/investments/InvestorForms";
import { fmt } from "@/components/documents/money";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, str, PAGE_SIZE } from "@/lib/list-params";

/** modules/investments.md — Investments › Investors: their wallets and the money locked for investments. */
export default async function InvestorsPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("investments.view");
  const sp = await searchParams;
  const q = str(sp, "q"), status = str(sp, "status", "active") as "active" | "paused" | "all", sort = str(sp, "sort", "name");
  const params: InvestorListQuery = { search: q, status, sort };
  const link = linker("/investments/investors", { q, status, sort }, { status: "active", sort: "name" });
  const sym = session.business!.currencySymbol;
  return (
    <div>
      <PageHeader title="Investors" desc="Money investors keep with you, and how much of it is locked for investments"
        back={can(session, "investments.dashboard") ? { href: "/investments", label: "Investments" } : undefined}
        actions={can(session, "investments.manage") ? <AddInvestorButton /> : undefined} />
      <Suspense fallback={<StatsSkeleton n={4} slim />}><Totals session={session} sym={sym} /></Suspense>
      <Toolbar>
        <form className="flex flex-wrap gap-1.5">
          <SearchBox defaultValue={q} placeholder="Search name or mobile…" className="w-64" hidden={{ status: status !== "active" ? status : undefined, sort: sort !== "name" ? sort : undefined }} />
          <Button type="submit" variant="secondary">Find</Button>
          {q && <LinkButton href={link({ q: "" })} variant="ghost">Clear</LinkButton>}
        </form>
        <span className="ml-auto" />
        <Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "active", label: "Active", tone: "green" }, { value: "paused", label: "Paused" }, { value: "all", label: "All" }]} />
      </Toolbar>
      <Suspense key={JSON.stringify(params)} fallback={<TableSkeleton cols={6} />}><Grid session={session} params={params} sort={sort} sortLink={link({ sort: "__SORT__" })} q={q} sym={sym} /></Suspense>
    </div>
  );
}

async function Totals({ session, sym }: { session: Session; sym: string }) {
  const t = await investorTotals(await getDb(), session);
  return (
    <div className={`mb-2 grid grid-cols-4 gap-2 ${STAT_STRIP}`}>
      <Stat slim label="In wallets" value={fmt(t.wallet, sym)} hint={`${t.count} active investor${t.count === 1 ? "" : "s"}`} />
      <Stat slim label="Locked" value={fmt(t.locked, sym)} hint="not for their own bills" tone="blue" />
      <Stat slim label="In deals" value={fmt(t.invested, sym)} hint="back when sold" />
      <Stat slim label="Free to spend" value={fmt(t.free, sym)} hint="at the shop" />
    </div>
  );
}

async function Grid({ session, params, sort, sortLink, q, sym }: { session: Session; params: InvestorListQuery; sort: string; sortLink: string; q: string; sym: string }) {
  const list = await listInvestors(await getDb(), session, { ...params, page: 1, pageSize: PAGE_SIZE });
  return <InvestorsTable initial={{ ...list, page: 1, pageSize: PAGE_SIZE }} loadMore={investorsPage.bind(null, params)} sort={sort} sortLink={sortLink} sym={sym}
    empty={<EmptyState title={q ? "No matches" : "No investors yet"} hint={q ? undefined : "Add a customer as an investor, then add funds to their wallet."} action={!q && can(session, "investments.manage") ? <AddInvestorButton /> : undefined} />} />;
}
