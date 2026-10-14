import { requirePermission } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { BusinessForm } from "./BusinessForm";
import { SetupCard, type SetupMode } from "@/components/settings/SetupCard";
import { isDesktop } from "@/lib/runtime";

export default async function BusinessSettings() {
  const s = await requirePermission("settings.business");
  const b = s.business!;
  const settings = (b.settings ?? {}) as { setup?: SetupMode; node?: { code?: string } };
  const setup: SetupMode = settings.setup ?? (isDesktop() ? "offline_hub" : "cloud");
  return <div><PageHeader title="Business profile" /><BusinessForm b={{ ...b, enabledModules: b.enabledModules ?? {} }} /><SetupCard current={setup} nodeCode={isDesktop() ? settings.node?.code ?? null : null} /></div>;
}
