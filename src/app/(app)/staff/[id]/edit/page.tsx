import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getStaff, hrOptions, ensureHrDefaults } from "@/lib/services/hrm";
import { activeCountries } from "@/lib/countries";
import { ProfileForm } from "@/components/hrm/ProfileForm";
import { plModulesOn, PL_MODULE_LABELS } from "@/lib/pl-modules";

export default async function EditStaffProfile({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("hrm.manage");
  await ensureHrDefaults(session);
  const st = await getStaff(session, Number((await params).id));
  if (!st) notFound();
  const o = await hrOptions(session);
  const name = `${st.user.firstName} ${st.user.lastName ?? ""}`.trim();
  return <ProfileForm userId={st.user.id} name={name} profile={st.profile as Record<string, unknown> | null} designation={st.designation} department={st.department}
    defaultLocationId={st.user.defaultLocationId} designations={o.designations} departments={o.departments} locations={o.locations}
    countries={activeCountries().map((c) => ({ code: c.code, name: c.name }))} payDetails={st.payDetails}
    plModules={plModulesOn(session.business?.enabledModules).map((m) => ({ value: m, label: PL_MODULE_LABELS[m] }))} />;
}
