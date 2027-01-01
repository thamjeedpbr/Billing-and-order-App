import Link from "next/link";
import { can, requirePermission } from "@/lib/auth/session";
import { displayScreens } from "@/lib/services/screens";
import { screenLinkHint } from "@/lib/db/tenant";
import { Badge, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { ScreenLinkButtons } from "@/components/kitchen/ScreenLinkButtons";
import { qrSvg, shareOrigin } from "@/lib/desktop/lan";

/**
 * Display screens per location: the customer order-status (token) screen and each kitchen station's display.
 * One place to open or copy the link for a TV / tablet, instead of hunting through Sales orders and the dashboard.
 */
export default async function DisplayScreensPage() {
  // setting up the TVs and tablets is kitchen set-up work, not something every sales-order user needs
  const session = await requirePermission("kitchen.stations.manage");
  // a business with its own database: shared screen links say which one (lib/db/tenant.ts)
  const hint = await screenLinkHint(session.business!.id);
  const locations = await displayScreens(session);
  const canManage = can(session, "kitchen.stations.manage");
  const canKds = can(session, "kitchen.kds.access");
  // links and QR codes carry the address the TVs use (a desktop hub: its Wi-Fi address)
  const origin = await shareOrigin();
  const qrs = new Map<string, string>();
  const qr = async (path: string) => { if (!qrs.has(path)) qrs.set(path, await qrSvg(origin + path)); return qrs.get(path)!; };
  for (const l of locations) { await qr(l.queuePath); for (const st of l.stations) if (st.hasDisplay) await qr(`/kds/${st.id}${hint ? `?${hint}` : ""}`); }

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Display screens" subtitle="Open these on a TV or tablet at each location"
        actions={<>
          {canKds && <LinkButton href="/kds">Kitchen display</LinkButton>}
          {canManage && <LinkButton href="/settings/kitchen-stations">Kitchen stations</LinkButton>}
        </>} />
      {locations.length === 0 && <EmptyState title="No locations you can access" />}
      <div className="grid gap-3">
        {locations.map((l) => {
          const here = l.stations;
          return (
            <Card key={l.id}>
              <h2 className="!flex items-center gap-1.5"><Icon name="pin" className="h-3.5 w-3.5" />{l.name}</h2>

              <div className="flex items-center justify-between gap-3 rounded-md border border-line px-3 py-2.5 max-sm:flex-col max-sm:items-start">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand-2"><Icon name="tv" /></span>
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold">Order status screen <span className="font-normal text-ink-soft">· for customers</span></div>
                    <div className="text-[11.5px] text-ink-soft">Shows token numbers being prepared and ready. No login — anyone with the link can view it, so share it only with your screens.</div>
                  </div>
                </div>
                <ScreenLinkButtons path={l.queuePath} what="Order status screen" origin={origin} qr={qrs.get(l.queuePath)} />
              </div>

              <div className="mt-3 mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft">Kitchen display · for staff</div>
              {here.length === 0 ? (
                <div className="flex items-center justify-between gap-3 rounded-md border border-dashed border-line px-3 py-2.5 text-[12.5px] text-ink-soft">
                  <span>No kitchen stations at this location yet — add one (e.g. &ldquo;Main kitchen&rdquo;) to get a kitchen display.</span>
                  {canManage && <LinkButton href="/settings/kitchen-stations" className="shrink-0">Add station</LinkButton>}
                </div>
              ) : (
                <div className="divide-y divide-line-soft rounded-md border border-line">
                  {here.map((s) => (
                    <div key={s.id} className="flex items-center justify-between gap-3 px-3 py-2 max-sm:flex-col max-sm:items-start">
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[11px] font-bold uppercase text-white" style={{ backgroundColor: s.color ?? "#e11d48" }}>{s.code ?? s.name.slice(0, 2)}</span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-[13px] font-semibold">{s.name}{s.open > 0 && <Badge tone="amber">{s.open} open</Badge>}</div>
                          <div className="text-[11.5px] text-ink-soft">{!s.hasDisplay ? `Printer only — tickets print on ${s.printer ?? "its printer"}; the counter types the weight from the slip (POS → Orders → Weigh)` : s.pin ? "Opens with the station PIN — no staff login needed" : "Needs a kitchen staff login (set a display PIN to use it on a shared device)"}</div>
                        </div>
                      </div>
                      {s.hasDisplay ? <ScreenLinkButtons path={`/kds/${s.id}${hint ? `?${hint}` : ""}`} what={`${s.name} display`} origin={origin} qr={qrs.get(`/kds/${s.id}${hint ? `?${hint}` : ""}`)} /> : <Badge tone="neutral">No screen</Badge>}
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
