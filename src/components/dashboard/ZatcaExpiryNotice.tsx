import Link from "next/link";
import { Alert } from "@/components/ui";
import { zatcaAlerts, zatcaDevices } from "@/lib/services/zatca-monitor";
import { zatcaQueueHealth } from "@/lib/services/zatca-watch";
import type { Session } from "@/lib/auth/session";

/**
 * Dashboard (docs/36 M1, in the app): every ZATCA problem the Monitor shows in red — a rejected bill, B2C bills near the
 * 24-hour limit, a device that can't reach ZATCA, a B2B invoice not cleared, bills not signed, a certificate running
 * out, the background run stopped. Owners and anyone with Settings › Business see it; the hourly watch emails them too.
 */
export async function ZatcaExpiryNotice({ session }: { session: Session }) {
  const b = session.business!;
  const devices = await zatcaDevices(b.id, { from: "", to: "" }, b.timeZone || "Asia/Riyadh");
  if (!devices.some((d) => d.status === "active")) return null;
  const alerts = (await zatcaAlerts(b.id, b.settings, devices, await zatcaQueueHealth(b.id))).filter((a) => a.tone === "red");
  if (!alerts.length) return null;
  return (
    <div className="mb-3"><Alert>
      <b>ZATCA e-invoicing — {alerts.length} thing{alerts.length === 1 ? "" : "s"} need{alerts.length === 1 ? "s" : ""} attention</b>
      <ul className="mt-1 list-disc pl-5">
        {alerts.slice(0, 5).map((a, i) => <li key={i}>{a.text}{a.href && <> <Link className="font-medium underline" href={a.href}>{a.link ?? "Open"}</Link></>}</li>)}
      </ul>
      {alerts.length > 5 && <Link className="font-medium underline" href="/settings/zatca">See all on the ZATCA monitor</Link>}
    </Alert></div>
  );
}
