import { Suspense } from "react";
import { can, ForbiddenError, requireSession, type Session } from "@/lib/auth/session";
import { commissionStaff, listCommissionEntries } from "@/lib/services/commissions";
import { commissionEntriesPage } from "@/lib/services/list-actions";
import { Button, EmptyState, Input, LinkButton, PageHeader, Select, TableSkeleton, Toolbar } from "@/components/ui";
import { EntriesTable } from "@/components/commissions/CommissionsUI";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { num, str, PAGE_SIZE } from "@/lib/list-params";

/** The commission ledger: every earned / reversed line with the bill it came from (newest first). */
export default async function CommissionEntriesPage({ searchParams }: { searchParams: SP }) {
  const session = await requireSession();
  if (!can(session, "commissions.view_own") && !can(session, "commissions.view_all")) throw new ForbiddenError("commissions.view_own");
  const sp = await searchParams;
  const from = str(sp, "from"), to = str(sp, "to");
  const user = can(session, "commissions.view_all") ? num(sp, "user") : session.user.id;
  return (
    <div>
      <PageHeader title="Commission entries" actions={<LinkButton href="/commissions">Back to staff</LinkButton>} />
      <Suspense key={JSON.stringify({ from, to, user })} fallback={<TableSkeleton cols={6} />}>
        <Body session={session} from={from} to={to} user={user} />
      </Suspense>
    </div>
  );
}

async function Body({ session, from, to, user }: { session: Session; from: string; to: string; user: number | null }) {
  const all = can(session, "commissions.view_all");
  const q = { from: from || undefined, to: to || undefined, userId: user };
  const [list, staff] = await Promise.all([listCommissionEntries(session, { ...q, page: 1, pageSize: PAGE_SIZE }), all ? commissionStaff(session) : Promise.resolve([])]);
  return (<>
    <Toolbar>
      <form className="flex flex-wrap gap-1.5">
        <Input type="date" name="from" defaultValue={from} className="!w-36" aria-label="From" />
        <Input type="date" name="to" defaultValue={to} className="!w-36" aria-label="To" />
        {all && <Select name="user" defaultValue={user ?? ""} className="!w-44" aria-label="Staff"><option value="">Everyone</option>{staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>}
        <Button type="submit" variant="secondary">Find</Button>
        {(from || to || (all && user)) && <LinkButton href="/commissions/entries" variant="ghost">Clear</LinkButton>}
      </form>
    </Toolbar>
    <EntriesTable initial={{ ...list, page: 1, pageSize: PAGE_SIZE }} loadMore={commissionEntriesPage.bind(null, q)} sym={session.business!.currencySymbol} showName={all && !user}
      empty={<EmptyState title="No commission entries" hint="Entries appear when a bill, repair or rental earns under a rule." />} />
  </>);
}
