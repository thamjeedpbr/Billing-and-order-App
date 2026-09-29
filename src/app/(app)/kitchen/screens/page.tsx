import Link from "next/link";
import { sql } from "drizzle-orm";
import { can, requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { queueKeyFor } from "@/lib/services/sales-orders";
import { Badge, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { ScreenLinkButtons } from "@/components/kitchen/ScreenLinkButtons";

/**
 * Display screens per location: the customer order-status (token) screen and each kitchen station's display.
 * One place to open or copy the link for a TV / tablet, instead of hunting through Sales orders and the dashboard.
 */
export default async function DisplayScreensPage() {
  const session = await requirePermission("sales_order.view_all");
  const bid = session.business!.id;
  const db = await getDb();
  const mine = can(session, "location.access_all") ? sql`` : sql`and l.id in (select location_id from user_locations where user_id = ${session.user.id})`;
  const [locations, stations] = await Promise.all([
    db.execute<{ id: number; name: string }>(sql`select l.id, l.name from locations l where l.business_id = ${bid} and l.deleted_at is null ${mine} order by l.id`),
    db.execute<{ id: number; name: string; code: string | null; color: string | null; location_id: number; pin: boolean; open: number }>(sql`
      select ks.id, ks.name, ks.code, ks.color, ks.location_id, coalesce(ks.display_pin, '') <> '' as pin,
             (select count(*) from kitchen_tickets kt where kt.station_id = ks.id and kt.status in ('sent', 'preparing', 'ready'))::int as open
      from kitchen_stations ks join locations l on l.id = ks.location_id
      where ks.business_id = ${bid} and ks.is_active and ks.deleted_at is null ${mine}
      order by ks.sort_order, ks.id`),
  ]);
  const queuePaths = await Promise.all(locations.map(async (l) => `/queue/${l.id}?k=${await queueKeyFor(session, l.id)}`));
  const canManage = can(session, "kitchen.stations.manage");
  const canKds = can(session, "kitchen.kds.access");

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Display screens" subtitle="Open these on a TV or tablet at each location"
        actions={<>
          {canKds && <LinkButton href="/kds">Kitchen display</LinkButton>}
          {canManage && <LinkButton href="/settings/kitchen-stations">Kitchen stations</LinkButton>}
        </>} />
      {locations.length === 0 && <EmptyState title="No locations you can access" />}
      <div className="grid gap-3">
        {locations.map((l, i) => {
          const here = stations.filter((s) => Number(s.location_id) === Number(l.id));
          return (
            <Card key={l.id}>
              <h2 className="!flex items-center gap-1.5"><Icon name="pin" className="h-3.5 w-3.5" />{l.name}</h2>

              <div className="flex items-center justify-between gap-3 rounded-md border border-line px-3 py-2.5">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand-2"><Icon name="tv" /></span>
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold">Order status screen <span className="font-normal text-ink-soft">· for customers</span></div>
                    <div className="text-[11.5px] text-ink-soft">Shows token numbers being prepared and ready. No login — anyone with the link can view it, so share it only with your screens.</div>
                  </div>
                </div>
                <ScreenLinkButtons path={queuePaths[i]!} what="Order status screen" />
              </div>

              <div className="mt-3 mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft">Kitchen display · for staff</div>
              {here.length === 0 ? (
                <div className="flex items-center justify-between gap-3 rounded-md border border-dashed border-line px-3 py-2.5 text-[12.5px] text-ink-soft">
                  <span>No kitchen stations at this location yet — add one (e.g. &ldquo;Cutting&rdquo;) to get a kitchen display.</span>
                  {canManage && <LinkButton href="/settings/kitchen-stations" className="shrink-0">Add station</LinkButton>}
                </div>
              ) : (
                <div className="divide-y divide-line-soft rounded-md border border-line">
                  {here.map((s) => (
                    <div key={s.id} className="flex items-center justify-between gap-3 px-3 py-2">
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[11px] font-bold uppercase text-white" style={{ backgroundColor: s.color ?? "#e11d48" }}>{s.code ?? s.name.slice(0, 2)}</span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-[13px] font-semibold">{s.name}{Number(s.open) > 0 && <Badge tone="amber">{s.open} open</Badge>}</div>
                          <div className="text-[11.5px] text-ink-soft">{s.pin ? "Opens with the station PIN — no staff login needed" : "Needs a kitchen staff login (set a display PIN to use it on a shared device)"}</div>
                        </div>
                      </div>
                      <ScreenLinkButtons path={`/kds/${s.id}`} what={`${s.name} display`} />
                    </div>
                  ))}
                </div>
              )}
            </Card>
          );
        })}
      </div>
      {canManage && <p className="mt-3 text-[11.5px] text-ink-soft">Manage stations, colours and display PINs in <Link href="/settings/kitchen-stations" className="text-brand hover:underline">Settings → Kitchen stations</Link>.</p>}
    </div>
  );
}
