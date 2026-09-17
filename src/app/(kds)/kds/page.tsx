import Link from "next/link";
import { redirect } from "next/navigation";
import { sql } from "drizzle-orm";
import { can, getSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";

/** /kds — pick a station (kitchen users). Devices without a login use /kds/[id] with the station PIN. */
export default async function KdsIndex() {
  const s = await getSession();
  if (!s) redirect("/login?next=/kds");
  if (!can(s, "kitchen.kds.access")) redirect("/");
  const db = await getDb();
  const stations = await db.execute<{ id: number; name: string; code: string | null; color: string | null; location: string; open: number }>(sql`
    select ks.id, ks.name, ks.code, ks.color, l.name as location,
           (select count(*) from kitchen_tickets kt where kt.station_id = ks.id and kt.status in ('sent','preparing','ready')) as open
    from kitchen_stations ks join locations l on l.id = ks.location_id
    where ks.business_id = ${s.business!.id} and ks.is_active and ks.deleted_at is null
    order by (ks.location_id = ${s.user.defaultLocationId ?? -1}) desc, ks.sort_order, ks.id`);
  return (
    <main className="mx-auto max-w-3xl p-8">
      <div className="mb-6 flex items-center justify-between">
        <div><h1 className="text-2xl font-bold">Kitchen display</h1><p className="text-sm text-zinc-400">Choose your station, {s.user.firstName}.</p></div>
        <span className="flex gap-2 text-sm">{can(s, "dashboard.view") && <Link href="/dashboard" className="rounded border border-zinc-700 px-3 py-1.5 hover:bg-zinc-800">Back to app</Link>}<a href="/logout" className="rounded border border-zinc-700 px-3 py-1.5 hover:bg-zinc-800">Sign out</a></span>
      </div>
      {stations.length === 0 && <p className="text-zinc-400">No kitchen stations yet. Ask the manager to add one under Settings → Kitchen stations.</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        {stations.map((st) => (
          <Link key={st.id} href={`/kds/${st.id}`} className="flex items-center gap-4 rounded-xl border border-zinc-800 bg-zinc-900 p-5 hover:border-zinc-600">
            <span className="flex h-12 w-12 items-center justify-center rounded-lg text-sm font-bold uppercase" style={{ backgroundColor: st.color ?? "#e11d48" }}>{st.code ?? st.name.slice(0, 2)}</span>
            <span className="min-w-0"><span className="block text-lg font-semibold">{st.name}</span><span className="block text-xs text-zinc-400">{st.location} · {Number(st.open)} open ticket{Number(st.open) === 1 ? "" : "s"}</span></span>
          </Link>
        ))}
      </div>
    </main>
  );
}
