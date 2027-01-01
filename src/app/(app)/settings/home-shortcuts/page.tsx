import { requirePermission } from "@/lib/auth/session";
import { LinkButton, PageHeader } from "@/components/ui";
import { HomeShortcutsForm } from "@/components/settings/HomeShortcutsForm";
import { HOME_SHORTCUTS, homeShortcutsOf, shortcutOn } from "@/lib/home-shortcuts";

/** Settings › Home shortcuts: which big buttons Home starts with, and in what order (modules/dashboard.md §Home shortcuts). */
export default async function HomeShortcutsPage() {
  const session = await requirePermission("settings.business");
  const b = session.business!;
  const chosen = homeShortcutsOf(b.settings);
  // a module's shortcuts are offered while it is on; one already chosen stays in the list, marked, so saving doesn't lose it
  const all = HOME_SHORTCUTS.map(({ href, label, desc, icon, group, perm, also }) => ({ href, label, desc, icon, group, on: shortcutOn({ perm, also }, b.enabledModules) }))
    .filter((x) => x.on || chosen.includes(x.href));
  return (
    <div>
      <PageHeader title="Home shortcuts" subtitle="The big buttons at the top of Home, for everyone in the business. Each person sees only the ones they are allowed to use."
        actions={<LinkButton href="/settings" variant="secondary" hotkey="Esc" data-hotkey="cancel">Back</LinkButton>} />
      <HomeShortcutsForm initial={chosen} all={all} />
    </div>
  );
}
