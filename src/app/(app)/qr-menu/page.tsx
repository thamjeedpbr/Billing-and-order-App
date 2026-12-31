import { can } from "@/lib/auth/session";
import { arrangedMenu, menuCategoryOptions } from "@/lib/services/qr-menu";
import { ArrangeMenu } from "@/components/qr-menu/ArrangeMenu";
import { qrGate } from "./gate";

export const dynamic = "force-dynamic";

/** docs/41 §3 — Arrange menu: what guests see and in which order, beside a live picture of the page. */
export default async function ArrangeMenuPage() {
  const g = await qrGate("Arrange menu");
  if (!g.ok) return g.block;
  const [data, categories] = await Promise.all([arrangedMenu(g.session.business!.id), menuCategoryOptions(g.session)]);
  return <ArrangeMenu data={data} allCategories={categories} canEdit={can(g.session, "qr_menu.arrange")} />;
}
