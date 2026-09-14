import { Suspense } from "react";
import { listContacts } from "@/lib/services/contacts";
import { contactsPage } from "@/lib/services/list-actions";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, TableSkeleton, Toolbar } from "@/components/ui";
import { ContactTable } from "@/components/tables/ContactTable";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, str, PAGE_SIZE } from "@/lib/list-params";

export async function ContactList({ kind, searchParams }: { kind: "customer" | "supplier"; searchParams: SP }) {
  const session = await requirePermission(kind === "supplier" ? "contact.supplier.view_all" : "contact.customer.view_all");
  const sp = await searchParams;
  const q = str(sp, "q"), status = str(sp, "status", "active") as "active" | "inactive" | "all", sort = str(sp, "sort", "-id");
  const params = { kind, search: q, status, sort };
  const title = kind === "supplier" ? "Suppliers" : "Customers"; const path = `/contacts/${kind}s`;
  const canCreate = can(session, kind === "supplier" ? "contact.supplier.create" : "contact.customer.create");
  const link = linker(path, { q, status, sort }, { status: "active", sort: "-id" });
  return (
    <div>
      <PageHeader title={title} actions={canCreate && <LinkButton href={`/contacts/new?kind=${kind}`} variant="primary" hotkey="F2" data-hotkey="new">New {kind}</LinkButton>} />
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Search name, mobile, code, GSTIN…" className="w-80" hidden={{ status: status !== "active" ? status : undefined }} /><Button type="submit" variant="secondary">Find</Button>{q && <LinkButton href={link({ q: "" })} variant="ghost">Clear</LinkButton>}</form>
        <span className="ml-auto" /><Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "active", label: "Active", tone: "green" }, { value: "inactive", label: "Inactive", tone: "red" }, { value: "all", label: "All" }]} />
      </Toolbar>
      <Suspense key={JSON.stringify(params)} fallback={<TableSkeleton cols={8} />}>
        <Grid session={session} params={params} kind={kind} sort={sort} sortLink={link({ sort: "__SORT__" })} q={q} title={title} canCreate={canCreate} />
      </Suspense>
    </div>
  );
}
async function Grid({ session, params, kind, sort, sortLink, q, title, canCreate }: { session: Session; params: Parameters<typeof listContacts>[1]; kind: "customer" | "supplier"; sort: string; sortLink: string; q: string; title: string; canCreate: boolean }) {
  const list = await listContacts(session, { ...params, page: 1, pageSize: PAGE_SIZE });
  return <ContactTable initial={list} loadMore={contactsPage.bind(null, params)} sort={sort} sortLink={sortLink} kind={kind} can={{ update: can(session, kind === "supplier" ? "contact.supplier.update" : "contact.customer.update"), deactivate: can(session, "contact.customer.deactivate"), purchase: can(session, "purchase.create") }}
    empty={<EmptyState title={q ? "No matches" : `No ${title.toLowerCase()} yet`} action={canCreate && !q ? <LinkButton href={`/contacts/new?kind=${kind}`} variant="primary">Add the first {kind}</LinkButton> : undefined} />} />;
}
