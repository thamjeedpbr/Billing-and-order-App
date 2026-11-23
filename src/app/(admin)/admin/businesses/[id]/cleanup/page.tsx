import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { requireSuperAdmin } from "@/lib/auth/session";
import { getControlDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { AdminHeader, Box } from "@/components/admin/ui";
import { CleanupForm } from "@/components/admin/CleanupForm";
import { SizeBar } from "@/components/admin/SizeBar";
import { previewCleanup } from "@/lib/services/db-cleanup";
import { limitDefaults } from "@/lib/services/db-size";
import { tenantById } from "@/lib/db/tenant";

export const dynamic = "force-dynamic";

/** Super admin › business › Data › Clean up (docs/29 §5a). Housekeeping only — the books are never offered. */
export default async function CleanupPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSuperAdmin();
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id < 1) notFound();
  const control = await getControlDb();
  const [b] = await control.select({ id: s.businesses.id, name: s.businesses.name }).from(s.businesses).where(eq(s.businesses.id, id));
  if (!b) notFound();
  const t = await tenantById(id).catch(() => null);
  const back = <Link href={`/admin/businesses/${id}?tab=data`} className="text-accent hover:underline">{b.name} › Data</Link>;
  if (t?.kind === "offline") return <div><AdminHeader title={`Clean up: ${b.name}`} subtitle={back} /><Box pad><p className="pt-3 text-[13.5px] text-ink-soft">This business works offline only: its data is on its PCs.</p></Box></div>;

  const [[z], [l], d] = await Promise.all([
    control.select().from(s.databaseSizes).where(eq(s.databaseSizes.businessId, id)),
    control.select({ status: s.logDatabases.status }).from(s.logDatabases).where(eq(s.logDatabases.businessId, id)),
    limitDefaults(),
  ]);
  let rows: Awaited<ReturnType<typeof previewCleanup>> = [];
  let error: string | null = null;
  try { rows = await previewCleanup(id); } catch (e) { error = e instanceof Error ? e.message : String(e); }
  const logHere = !l || l.status === "stopped";
  return (
    <div className="flex max-w-[1100px] flex-col gap-3.5">
      <AdminHeader title={`Clean up: ${b.name}`} subtitle={<>{back} · main database <span className="inline-block align-middle"><SizeBar bytes={z?.mainBytes} limitMb={z?.limitMb ?? d.mainLimitMb} estimated={z?.mainEstimated} compact /></span></>} />
      {logHere && (z?.logBytes ?? 0) > 0 && (
        <Box pad>
          <div className="flex flex-wrap items-center gap-3 pt-3 text-[13.5px]">
            <p className="min-w-0 flex-1"><b>Best first: move the log out.</b> The system log is {Math.round((z?.logBytes ?? 0) / 1024 / 1024)} MB of this database. A log database frees that space and keeps every line. Or tick &ldquo;Old log lines&rdquo; below.</p>
            <Link href={`/admin/businesses/${id}?tab=data`} className="inline-flex h-9 items-center rounded-lg bg-accent px-3 text-[13.5px] font-semibold text-white hover:opacity-90">Set up a log database</Link>
          </div>
        </Box>
      )}
      {error ? <Box pad><p className="pt-3 text-[13.5px] text-stop">Can&apos;t read its database: {error}</p></Box> : <CleanupForm businessId={id} rows={rows} />}
      <p className="text-[12.5px] text-ink-soft">Never offered here: sales, purchases, returns, payments, journals, stock, cancelled bills with a number, repair / rental / serial history. They are the books and must be kept for tax. To make those smaller, move it to a bigger database. Sign-in codes, store sessions and AI call history are already removed every day.</p>
    </div>
  );
}
