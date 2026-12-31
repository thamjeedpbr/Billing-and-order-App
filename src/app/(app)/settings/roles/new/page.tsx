import Link from "next/link";
import { requirePermission } from "@/lib/auth/session";
import { CORE_MODULES, DEFAULT_ROLES, PERMISSIONS, READY_ROLES } from "@/lib/auth/permissions";
import { DEFAULT_ROLE_HOME } from "@/lib/auth/landing-screens";
import { enabledModules } from "@/lib/auth/modules";
import { RoleForm } from "@/components/settings/RoleForm";
import { SideSection } from "@/components/ui/EditorLayout";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { str } from "@/lib/list-params";

/** New role: empty, or `?from=` one of the ready-made roles, filled in to look over and save. */
export default async function NewRole({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("role.create");
  const modules = enabledModules(session);
  const ready = READY_ROLES.filter((r) => !r.module || CORE_MODULES.has(r.module) || modules.includes(r.module));
  const wanted = str(await searchParams, "from");
  const from = ready.find((r) => r.name === wanted);
  const pick = from && DEFAULT_ROLES[from.name];
  return <RoleForm companyEditDays={session.business!.transactionEditDays ?? 30} key={from?.name ?? ""} id={null} defs={PERMISSIONS} modules={modules}
    initial={from && pick ? { name: from.name, description: from.hint, isDefaultForNewUsers: false, homeScreen: DEFAULT_ROLE_HOME[from.name] ?? "auto", posUiMode: null, permissions: PERMISSIONS.map((p) => p.key).filter(pick) } : null}
    ready={<SideSection key="ready" title="Start from">
      <div className="flex flex-wrap gap-1.5">{ready.map((r) => (
        <Link key={r.name} href={r === from ? "/settings/roles/new" : `/settings/roles/new?from=${encodeURIComponent(r.name)}`} title={r.hint} aria-current={r === from || undefined}
          className={`inline-flex min-h-9 items-center rounded-lg border px-2.5 text-[13.5px] font-medium max-sm:min-h-11 ${r === from ? "border-accent bg-brand-soft text-accent-2" : "border-line bg-white hover:border-accent"}`}>{r.name}</Link>))}</div>
    </SideSection>} />;
}
