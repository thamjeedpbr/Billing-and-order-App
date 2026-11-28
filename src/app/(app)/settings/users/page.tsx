import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { listUsers } from "@/lib/services/users";
import { usersPage } from "@/lib/services/list-actions";
import { Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, TableSkeleton, Toolbar } from "@/components/ui";
import { UserTable } from "@/components/tables/UserTable";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, str, PAGE_SIZE } from "@/lib/list-params";
import { SignOutAllButton } from "@/components/settings/UserSignOut";
import { isDesktop } from "@/lib/runtime";

export default async function UsersPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("user.view");
  const sp = await searchParams;
  const q = str(sp, "q"), status = str(sp, "status", "active") as "active" | "inactive" | "all", login = str(sp, "login", "all") as "yes" | "no" | "all", sort = str(sp, "sort", "-id");
  const params = { search: q, status, login, sort };
  const link = linker("/settings/users", { q, status, login, sort }, { status: "active", login: "all", sort: "-id" });
  // website sign-ins only (the desktop app signs in on its own PC)
  const signOut = can(session, "user.sign_out") && !isDesktop();
  return (
    <div>
      <PageHeader title="Staff" actions={<>{signOut && <SignOutAllButton />}<LinkButton href="/settings/roles">Roles</LinkButton>{can(session, "user.create") && <LinkButton href="/settings/users/new" variant="primary" hotkey="F2" data-hotkey="new">New staff member</LinkButton>}</>} />
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Search name, username, email, mobile…" className="w-80" hidden={{ status: status !== "active" ? status : undefined, login: login !== "all" ? login : undefined }} /><Button type="submit" variant="secondary">Find</Button>{q && <LinkButton href={link({ q: "" })} variant="ghost">Clear</LinkButton>}</form>
        <span className="ml-auto" /><Segmented value={login} href={(v) => link({ login: v })} options={[{ value: "all", label: "Everyone" }, { value: "yes", label: "Sign in" }, { value: "no", label: "No sign-in" }]} /><Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "active", label: "Active", tone: "green" }, { value: "inactive", label: "Inactive", tone: "red" }, { value: "all", label: "All" }]} />
      </Toolbar>
      <Suspense key={JSON.stringify(params)} fallback={<TableSkeleton cols={5} />}><Grid session={session} params={params} sort={sort} sortLink={link({ sort: "__SORT__" })} q={q} /></Suspense>
    </div>
  );
}
async function Grid({ session, params, sort, sortLink, q }: { session: Session; params: Parameters<typeof listUsers>[1]; sort: string; sortLink: string; q: string }) {
  const list = await listUsers(session, { ...params, page: 1, pageSize: PAGE_SIZE });
  return <UserTable initial={list} loadMore={usersPage.bind(null, params)} sort={sort} sortLink={sortLink} selfId={session.user.id} canUpdate={can(session, "user.update")} canDeactivate={can(session, "user.deactivate")} canSignOut={can(session, "user.sign_out") && !isDesktop()} empty={<EmptyState title={q ? "No matches" : "No staff yet"} />} />;
}
