import { payingBranch } from "@/lib/auth/locations";
import { Suspense } from "react";
import { listContacts, type ContactListQuery } from "@/lib/services/contacts";
import { contactKpis } from "@/lib/services/contact-insights";
import { contactsPage } from "@/lib/services/list-actions";
import { paymentOptions } from "@/lib/services/purchase-options";
import { requirePermission, can, canPayDues, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { and, eq, isNull } from "drizzle-orm";
import { Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, Select, Stat, StatsSkeleton, TableSkeleton, Toolbar, STAT_STRIP } from "@/components/ui";
import { ContactTable } from "@/components/tables/ContactTable";
import { ExportContactsButton } from "@/components/contacts/ContactListActions";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, str, num, PAGE_SIZE } from "@/lib/list-params";
import { fmt } from "@/components/documents/money";

export async function ContactList({ kind, searchParams }: { kind: "customer" | "supplier"; searchParams: SP }) {
  const session = await requirePermission(kind === "supplier" ? "contact.supplier.view_all" : "contact.customer.view_all");
  const sp = await searchParams;
  const q = str(sp, "q"), status = str(sp, "status", "active") as "active" | "inactive" | "all", sort = str(sp, "sort", "-id");
  const due = str(sp, "due", "any") as NonNullable<ContactListQuery["due"]>, groupId = num(sp, "group") || null;
  const params: ContactListQuery = { kind, search: q, status, sort, due, groupId };
  const title = kind === "supplier" ? "Suppliers" : "Customers"; const path = `/contacts/${kind}s`;
  const canCreate = can(session, kind === "supplier" ? "contact.supplier.create" : "contact.customer.create");
  const link = linker(path, { q, status, sort, due, group: groupId ? String(groupId) : "" }, { status: "active", sort: "-id", due: "any", group: "" });
  const db = await getDb();
  const groups = kind === "customer" ? await db.select({ id: s.customerGroups.id, name: s.customerGroups.name }).from(s.customerGroups).where(and(eq(s.customerGroups.businessId, session.business!.id), isNull(s.customerGroups.deletedAt))).orderBy(s.customerGroups.name) : [];
  return (
    <div>
      <PageHeader title={title} actions={<>
        {can(session, "contact.import") && canCreate && <LinkButton href={`/contacts/import?kind=${kind}`} variant="secondary">Import</LinkButton>}
        {can(session, "contact.export") && <ExportContactsButton query={params} filename={`${kind}s`} />}
        {canCreate && <LinkButton href={`/contacts/new?kind=${kind}`} variant="primary" hotkey="F2" data-hotkey="new">New {kind}</LinkButton>}
      </>} />
      <Suspense fallback={<StatsSkeleton n={4} slim />}><Kpis session={session} kind={kind} link={link} /></Suspense>
      <Toolbar>
        <form className="flex flex-wrap gap-1.5">
          <SearchBox defaultValue={q} placeholder="Search name, mobile, code, tax no.…" className="w-72" hidden={{ status: status !== "active" ? status : undefined, due: due !== "any" ? due : undefined, group: groupId ? String(groupId) : undefined }} />
          {groups.length > 0 && <Select name="group" defaultValue={groupId ?? ""} className="!w-40"><option value="">All groups</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</Select>}
          <Button type="submit" variant="secondary">Find</Button>
          {(q || groupId) && <LinkButton href={link({ q: "", group: "" })} variant="ghost">Clear</LinkButton>}
        </form>
        <span className="ml-auto" />
        <Segmented value={due} href={(v) => link({ due: v })} options={[{ value: "any", label: "All" }, { value: "due", label: kind === "customer" ? "Has due" : "We owe", tone: "amber" }, { value: "overdue", label: "Overdue", tone: "red" }, { value: "credit", label: kind === "customer" ? "In credit" : "They owe us", tone: "green" }, { value: "none", label: "Settled" }]} />
        <Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "active", label: "Active", tone: "green" }, { value: "inactive", label: "Inactive", tone: "red" }, { value: "all", label: "All" }]} />
      </Toolbar>
      <Suspense key={JSON.stringify(params)} fallback={<TableSkeleton cols={5} />}>
        <Grid session={session} params={params} kind={kind} sort={sort} sortLink={link({ sort: "__SORT__" })} q={q} title={title} canCreate={canCreate} />
      </Suspense>
    </div>
  );
}

async function Kpis({ session, kind, link }: { session: Session; kind: "customer" | "supplier"; link: (p: Record<string, string>) => string }) {
  const k = await contactKpis(session, kind);
  const sym = session.business!.currencySymbol ?? "₹";
  return (
    <div className={`mb-2 grid grid-cols-2 gap-2 lg:grid-cols-4 ${STAT_STRIP}`}>
      <Stat slim label={kind === "customer" ? "Total due from customers" : "Total we owe suppliers"} value={fmt(k.due, sym)} hint={`${k.withDue} ${kind}${k.withDue === 1 ? "" : "s"} with a balance`} tone={Number(k.due) > 0 ? "amber" : "green"} href={link({ due: "due" })} />
      <Stat slim label="Overdue" value={k.overdue} hint="past pay terms (30 days when none)" tone={k.overdue ? "red" : "neutral"} href={link({ due: "overdue" })} />
      <Stat slim label={kind === "customer" ? "Advances / credit held" : "They owe us"} value={fmt(k.credit, sym)} tone={Number(k.credit) > 0 ? "blue" : "neutral"} href={link({ due: "credit" })} />
      <Stat slim label={`Active ${kind}s`} value={k.count} />
    </div>
  );
}

async function Grid({ session, params, kind, sort, sortLink, q, title, canCreate }: { session: Session; params: ContactListQuery; kind: "customer" | "supplier"; sort: string; sortLink: string; q: string; title: string; canCreate: boolean }) {
  const canCollect = canPayDues(session, kind === "supplier" ? "out" : "in");
  const [list, payment] = await Promise.all([listContacts(session, { ...params, page: 1, pageSize: PAGE_SIZE }), canCollect ? paymentOptions(session, payingBranch(session)) : undefined]);
  const sym = session.business!.currencySymbol ?? "₹";
  return <ContactTable initial={list} loadMore={contactsPage.bind(null, params)} sort={sort} sortLink={sortLink} kind={kind} sym={sym}
    can={{ update: can(session, kind === "supplier" ? "contact.supplier.update" : "contact.customer.update"), deactivate: can(session, kind === "supplier" ? "contact.supplier.update" : "contact.customer.deactivate"), purchase: can(session, "purchase.create"), pay: canCollect, ledger: can(session, "contact.view_ledger"), share: can(session, "contact.share_statement") }} payment={payment} businessName={session.business!.name}
    empty={<EmptyState title={q ? "No matches" : `No ${title.toLowerCase()} yet`} action={canCreate && !q ? <LinkButton href={`/contacts/new?kind=${kind}`} variant="primary">Add the first {kind}</LinkButton> : undefined} />} />;
}
