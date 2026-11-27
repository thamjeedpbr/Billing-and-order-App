import { requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { PageHeader } from "@/components/ui";
import { ModulesForm } from "./ModulesForm";

/** Settings › Modules: which optional modules this business uses (Kitchen, Lanes, Lane reports, Repair…) and its kind of shop. */
export default async function ModulesSettings() {
  const s = await requirePermission("settings.business");
  // the business's own switches (the session's are already cut down by the plan) and the plan's ceiling
  const [own] = await (await getDb()).$client<{ m: Record<string, boolean> | null; t: string }[]>`select enabled_modules as m, shop_type as t from businesses where id = ${s.business!.id}`;
  return (
    <div>
      <PageHeader title="Modules" subtitle="Switch the parts of the app this business uses on or off" />
      <ModulesForm enabled={own?.m ?? s.business!.enabledModules ?? {}} shopType={own?.t ?? "general"} planModules={s.sub?.features.modules ?? null} planName={s.sub?.planName ?? null} />
    </div>
  );
}
