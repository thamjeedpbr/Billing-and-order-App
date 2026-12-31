import { can } from "@/lib/auth/session";
import { arrangedMenu, listDesigns } from "@/lib/services/qr-menu";
import { storeImageUrl } from "@/lib/store/images";
import { guideForShop } from "@/lib/qr-menu/guide";
import { DesignEditor } from "@/components/qr-menu/DesignEditor";
import { qrGate } from "../gate";

export const dynamic = "force-dynamic";

/** docs/41 §3b — Menu design: the page's colours, and a design made by the owner's AI from docs/42. */
export default async function MenuDesignPage() {
  const g = await qrGate("Menu design");
  if (!g.ok) return g.block;
  const [data, designs] = await Promise.all([arrangedMenu(g.session.business!.id), listDesigns(g.session)]);
  const { settings } = data;
  const guide = guideForShop({ shop: settings.shopName || data.shop, categories: data.categories.filter((c) => c.on).map((c) => c.title || c.name), colors: settings.colors, pictures: settings.pictures.map((p) => p.name) });
  return <DesignEditor data={data} designs={designs} guide={guide} pictures={settings.pictures.map((p) => ({ name: p.name, url: storeImageUrl(p.key)! }))} canEdit={can(g.session, "qr_menu.design")} />;
}
