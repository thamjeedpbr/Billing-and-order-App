import Link from "next/link";
import { Alert } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { zatcaExpiring } from "@/lib/services/zatca";
import type { Session } from "@/lib/auth/session";

const DAY = 86_400_000;
/** Whole days from now until `at` (negative once it has passed). */
function daysLeft(at: Date) { return Math.floor((at.getTime() - Date.now()) / DAY); }

/** Dashboard: a ZATCA certificate (any shop's unit) runs out within 30 days — Settings › ZATCA sets it up again. */
export async function ZatcaExpiryNotice({ session }: { session: Session }) {
  const units = await zatcaExpiring(session.business!.id);
  if (!units.length) return null;
  const tz = session.business!.timeZone;
  return (
    <div className="mb-3"><Alert>
      {units.map((u) => {
        const d = u.certExpiresAt ? daysLeft(u.certExpiresAt) : 0;
        return <div key={u.id}>ZATCA: the certificate of <b>{u.shop ?? "the whole business"}</b> ({u.commonName}) {d < 0 ? "has run out — its bills are not signed" : `runs out in ${d} day${d === 1 ? "" : "s"}`} ({fmtDate(u.certExpiresAt, tz)}). <Link className="font-medium underline" href="/settings/zatca?tab=devices">Renew the certificate</Link></div>;
      })}
    </Alert></div>
  );
}
