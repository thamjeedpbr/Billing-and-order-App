import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { clearImpersonation, getSession, impersonation, supabaseServer } from "@/lib/auth/session";
import { isDesktop } from "@/lib/runtime";
import { ToastHost } from "@/components/ui/toast";

/** Super admin area (docs/19 §9): the platform's own screens — plans, businesses, subscriptions. Website only. */
async function signOut() { "use server"; await clearImpersonation(); await (await supabaseServer()).auth.signOut(); redirect("/login"); }

const NAV = [{ href: "/admin", label: "Dashboard" }, { href: "/admin/businesses", label: "Businesses" }, { href: "/admin/plans", label: "Plans" }];

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  if (isDesktop()) notFound();
  // still "logged in as" a business user in this browser: end that first (a plain link — it's a route handler)
  if (await impersonation()) redirect("/admin/impersonate/stop");
  const s = await getSession();
  if (!s) redirect("/login?next=/admin");
  if (!s.user.isSuperAdmin) notFound();
  return (
    <div className="min-h-screen bg-app">
      <header className="flex items-center gap-4 border-b border-line bg-title px-5 py-2.5 text-white">
        <span className="flex items-center gap-2 text-[14px] font-semibold"><span className="flex h-6 w-6 items-center justify-center rounded bg-brand text-[12px] font-bold">B</span>Super admin</span>
        <nav className="flex gap-1 text-[13px]">{NAV.map((n) => <Link key={n.href} href={n.href} className="rounded px-2.5 py-1 text-white/80 hover:bg-white/10 hover:text-white">{n.label}</Link>)}</nav>
        <div className="ml-auto flex items-center gap-3 text-[12.5px] text-white/70">
          {s.business && <Link href="/dashboard" className="hover:text-white">Open {s.business.name} →</Link>}
          <span>{s.user.firstName}</span>
          <form action={signOut}><button className="rounded px-2 py-1 hover:bg-white/10 hover:text-white">Sign out</button></form>
        </div>
      </header>
      <main className="mx-auto max-w-[1280px] p-5">{children}</main>
      <ToastHost />
    </div>
  );
}
