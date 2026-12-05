import Link from "next/link";
import { Wordmark } from "@/components/brand/Logo";
import { notFound, redirect } from "next/navigation";
import { clearImpersonation, getSession, impersonation, supabaseServer } from "@/lib/auth/session";
import { adminCounts } from "@/lib/services/platform-overview";
import { isDesktop } from "@/lib/runtime";
import { ToastHost } from "@/components/ui/toast";
import { AdminNav } from "@/components/admin/AdminNav";
import { NewVersionNotice } from "@/components/shell/NewVersionNotice";

/** Super admin area (docs/19 §9): the platform's own screens — dashboard, businesses, plans, payments, PCs. Website only. */
async function signOut() { "use server"; await clearImpersonation(); await (await supabaseServer()).auth.signOut(); redirect("/login"); }

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  if (isDesktop()) notFound();
  // still "logged in as" a business user in this browser: end that first (a plain link — it's a route handler).
  // This is also why "Log in as" starts from a route handler, not a server action (admin/impersonate/start).
  if (await impersonation()) redirect("/admin/impersonate/stop");
  const s = await getSession();
  if (!s) redirect("/login?next=/admin");
  if (!s.user.isSuperAdmin) notFound();
  const c = await adminCounts();
  const initials = `${s.user.firstName?.[0] ?? ""}${s.user.lastName?.[0] ?? ""}`.toUpperCase() || "SA";
  return (
    <div className="flex min-h-screen flex-col bg-app">
      <header className="sticky top-0 z-30 flex h-[52px] items-stretch gap-1 bg-title px-3 text-white sm:px-5">
        <Link href="/admin" title={process.env.APP_URL?.replace(/^https?:\/\//, "")} className="mr-1 flex shrink-0 items-center gap-3 border-r border-white/15 pr-4">
          <Wordmark tone="light" erp={false} className="text-[19px]" />
          <b className="hidden border-l border-white/25 pl-3 text-[14px] md:block">Super admin</b>
        </Link>
        <AdminNav businesses={c.businesses} due={c.due} databases={c.databases} />
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <form action="/admin/businesses" className="hidden xl:block">
            <label className="flex h-9 w-[250px] items-center gap-2 rounded-lg border border-white/20 bg-white/10 px-3 text-[13.5px] text-white/70 focus-within:bg-white/15">
              <input name="q" data-hotkey="search" placeholder="Find a business or owner…" className="w-full bg-transparent text-white placeholder:text-white/70 focus:outline-none" />
              <span className="kbd">F3</span>
            </label>
          </form>
          <Link href="/admin/businesses/new" className="hidden h-9 items-center rounded-lg bg-white px-3.5 text-[13.5px] font-semibold text-brand hover:bg-brand-soft sm:flex">+ New business</Link>
          <details className="relative">
            <summary className="grid h-8 w-8 cursor-pointer list-none place-items-center rounded-full bg-white text-[12px] font-bold text-brand" title={s.user.firstName}>{initials}</summary>
            <div className="absolute right-0 top-10 z-40 w-56 rounded-lg border border-line bg-white p-1 text-[13.5px] text-ink shadow-[0_16px_40px_rgba(11,61,145,.2)]">
              <div className="border-b border-line-soft px-3 py-2"><b className="block">{`${s.user.firstName} ${s.user.lastName ?? ""}`.trim()}</b><span className="text-[12px] text-ink-soft">{s.user.email ?? "Super admin"}</span></div>
              {s.business && <Link href="/dashboard" className="block rounded px-3 py-2 hover:bg-sel">Open {s.business.name}</Link>}
              <form action={signOut}><button className="w-full rounded px-3 py-2 text-left hover:bg-sel">Sign out</button></form>
            </div>
          </details>
        </div>
      </header>
      {/* window scroll: table headings pin under the 52px top band */}
      <main className="mx-auto w-full max-w-[1440px] flex-1 p-3 [--pin-h:52px] sm:p-5">{children}</main>
      <NewVersionNotice />
      <ToastHost />
    </div>
  );
}
