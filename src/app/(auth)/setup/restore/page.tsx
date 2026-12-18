import { notFound, redirect } from "next/navigation";
import { gdriveClient } from "@/lib/desktop/gdrive";
import { isDesktop } from "@/lib/runtime";
import { RestoreOnNewPc } from "./RestoreOnNewPc";

export const metadata = { title: "Restore a backup" };
export const dynamic = "force-dynamic";

/** Desktop app, first run on a replaced PC: bring the shop back from a backup (docs/38 §14). */
export default async function RestorePage() {
  if (!isDesktop() || process.env.DESKTOP_SETUP === "direct") notFound();
  if (!(await (await import("@/lib/desktop/login")).desktopNeedsSetup())) redirect("/login");
  if ((await (await import("@/lib/desktop/licence-state")).desktopLicencePayload())?.cloud) redirect("/setup");
  return <RestoreOnNewPc gdrive={!!gdriveClient()} />;
}
