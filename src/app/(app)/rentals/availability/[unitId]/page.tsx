import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { Badge, Card, EmptyState, RecordHeader } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { unitBookings } from "@/lib/services/rental-queries";
import { fmtDateTime } from "@/lib/format";

const TONE: Record<string, "neutral" | "green" | "amber" | "red" | "blue"> = { held: "blue", out: "amber", returned: "green", cancelled: "red", swapped: "neutral" };

/** One rental unit's bookings and maintenance holds (the availability board's click-through). */
export default async function RentalUnitPage({ params, searchParams }: { params: Promise<{ unitId: string }>; searchParams: SP }) {
  const { unitId } = await params;
  const sp = await searchParams;
  const session = await requirePermission("rental.calendar");
  const tz = session.business!.timeZone;
  const d = await unitBookings(session, Number(unitId));
  if (!d) notFound();
  const qs = new URLSearchParams(Object.entries(sp).filter(([k, v]) => ["from", "to", "loc"].includes(k) && typeof v === "string") as Array<[string, string]>).toString();
  const now = new Date().getTime();
  return (
    <div>
      <RecordHeader backHref={`/rentals/availability${qs ? `?${qs}` : ""}`} title={<span className="font-mono">{d.unit.serial}</span>}
        meta={<><Link href={`/products/${d.unit.productId}`} className="text-brand hover:underline">{d.unit.name}</Link>{d.unit.location ? ` · ${d.unit.location}` : ""}</>}
        pills={<Badge tone={d.unit.status === "in_stock" ? "green" : d.unit.status === "rented" ? "amber" : "red"}>{d.unit.status.replace(/_/g, " ")}</Badge>} />
      <div className="grid gap-3 lg:grid-cols-[1fr_320px]">
        <Card><h2>Bookings</h2>
          {!d.bookings.length ? <EmptyState title="Never booked" /> : <table className="dt"><thead><tr><th>Rental</th><th>Customer</th><th>From</th><th>To</th><th>Status</th><th>Back</th></tr></thead>
            <tbody>{d.bookings.map((b) => (
              <tr key={b.id}>
                <td><Link href={`/rentals/${b.rental_id}`} className="text-brand hover:underline">{b.rent_no}</Link></td><td>{b.customer}</td>
                <td className="tabular-nums text-[12.5px]">{fmtDateTime(b.start_at, tz)}</td>
                <td className={`tabular-nums text-[12.5px] ${b.status === "out" && new Date(b.end_at).getTime() < now ? "font-semibold text-red-700" : ""}`}>{fmtDateTime(b.end_at, tz)}</td>
                <td><Badge tone={TONE[b.status] ?? "neutral"}>{b.status}</Badge>{b.return_condition && b.return_condition !== "good" && <Badge tone="red">{b.return_condition}</Badge>}</td>
                <td className="tabular-nums text-[12px]">{b.returned_at ? fmtDateTime(b.returned_at, tz) : "—"}</td>
              </tr>))}</tbody></table>}
        </Card>
        <Card><h2>Maintenance holds</h2>
          {!d.holds.length ? <p className="text-[13px] text-ink-soft">None.</p> : <ul className="divide-y divide-line-soft text-[12.5px]">{d.holds.map((h) => (
            <li key={h.id} className="py-1.5"><div>{fmtDateTime(h.start_at, tz)} → {h.end_at ? fmtDateTime(h.end_at, tz) : "until released"}</div>
              <div className="text-ink-soft">{h.reason ?? "—"}{h.released_at ? ` · released ${fmtDateTime(h.released_at, tz)}` : ""}</div></li>))}</ul>}
          <Link href="/rentals/holds" className="mt-2 inline-block text-[12.5px] text-brand hover:underline">Manage holds</Link>
        </Card>
      </div>
    </div>
  );
}
