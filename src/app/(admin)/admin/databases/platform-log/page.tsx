import Link from "next/link";
import { Suspense } from "react";
import { AdminHeader } from "@/components/admin/ui";
import { LogDatabaseSection } from "@/components/admin/LogDatabaseSection";
import { requireSuperAdmin } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

/** Super admin › Databases › Platform log database (docs/29 §5): where what super admins and the platform did is kept. */
export default async function PlatformLogPage() {
  await requireSuperAdmin();
  return (
    <div className="flex max-w-[900px] flex-col gap-3.5">
      <AdminHeader title="Platform log database" subtitle={<>Where the <Link href="/admin/activity" className="text-accent hover:underline">System log</Link> of the platform is kept: plans, payments, log in as, databases, PCs. Each business&apos;s own log is set on its Data tab.</>} />
      <Suspense fallback={<div className="rounded-[10px] border border-line bg-white px-3.5 py-3 text-[13px] text-ink-soft">Reading…</div>}>
        <LogDatabaseSection owner={0} />
      </Suspense>
    </div>
  );
}
