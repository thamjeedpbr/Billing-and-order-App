import { redirect } from "next/navigation";
import { getSession, can, supabaseServer } from "@/lib/auth/session";
import { getDb, schema } from "@/lib/db/client";
import { eq, and } from "drizzle-orm";
import { AppShell } from "@/components/shell/AppShell";
import { NAV_GROUPS, QUICK_NEW } from "@/components/shell/nav";
import { isDesktop } from "@/lib/runtime";

async function signOut() { "use server"; if (isDesktop()) await (await import("@/lib/desktop/login")).desktopSignOut(); else await (await supabaseServer()).auth.signOut(); redirect("/login"); }

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const s = await getSession();
  if (!s) redirect("/login");
  const db = await getDb();
  const loc = s.user.defaultLocationId ? await db.query.locations.findFirst({ where: and(eq(schema.locations.id, s.user.defaultLocationId), eq(schema.locations.businessId, s.business!.id)) }) : null;
  const roleRows = await db.select({ name: schema.roles.name }).from(schema.userRoles).innerJoin(schema.roles, eq(schema.roles.id, schema.userRoles.roleId)).where(eq(schema.userRoles.userId, s.user.id));
  const nav = NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => i.perm.endsWith(".*") ? [...s.permissions].some((k) => k.startsWith(i.perm.slice(0, -1)) && can(s, k)) : can(s, i.perm)) })).filter((g) => g.items.length);
  const quickNew = QUICK_NEW.filter((q) => can(s, q.perm));
  return (
    <AppShell nav={nav} quickNew={quickNew} business={s.business?.name ?? "Billing App"} location={loc?.name ?? "No location"} user={`${s.user.firstName} ${s.user.lastName ?? ""}`.trim()} roles={roleRows.map((r) => r.name).join(", ") || "—"} signOut={signOut}>
      {children}
    </AppShell>
  );
}
