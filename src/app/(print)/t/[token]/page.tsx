import { notFound } from "next/navigation";
import { businessOfPublicToken, withBusiness } from "@/lib/db/tenant";
import { TRACK_TOKEN_RE, trackJob } from "@/lib/services/repair";
import { publicShop } from "@/lib/services/public-docs";
import { allow, clientIp } from "@/lib/rate-limit";
import { ApproveBox } from "./ApproveBox";
import { fmt } from "@/components/documents/money";
import { showPhone, waNumber } from "@/lib/phone-core";
import { businessCountry } from "@/lib/countries";

/**
 * Public repair tracking (modules/repair.md §8): no login; the token is `<businessId>-<22 random characters>` and can be
 * rotated by the shop. Shows the shop, the job, its status and money — never the lock, notes, costs or the technician.
 */
export const dynamic = "force-dynamic";
export const metadata = { title: "Repair status", robots: { index: false, follow: false }, referrer: "no-referrer" as const };

const STEPS = [["received", "Received"], ["in_progress", "Repairing"], ["ready", "Ready"], ["delivered", "Delivered"]] as const;
const stepOf = (s: string) => (s === "received" ? 0 : s === "ready" ? 2 : s === "delivered" ? 3 : 1);

async function TrackPage({ token }: { token: string }) {
  // a link is opened a few times a day; dozens of different tokens a minute from one address is someone guessing
  const ip = await clientIp();
  if (!allow(`track:${ip}`, 60, 60_000)) return <Busy />;
  const t = await trackJob(token);
  if (!t) notFound();
  const shop = await publicShop(t.businessId, { locationId: t.locationId });
  const sym = t.currencySymbol;
  const dt = new Intl.DateTimeFormat("en-IN", { timeZone: t.timeZone, day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" });
  const closed = t.status === "cancelled" || t.status === "returned_unrepaired";
  const step = stepOf(t.status);
  const phone = shop?.mobile ? waNumber(shop.mobile, businessCountry(t)) : "";
  return (
    <div className="mx-auto max-w-[480px] px-4">
      <article className="overflow-hidden rounded-2xl bg-white shadow-[0_8px_24px_rgba(16,24,40,.12)]">
        <header className="bg-gradient-to-br from-[#1f45d1] to-[#1e3a8a] px-5 py-5 text-white">
          <div className="text-[13px] opacity-80">{shop?.name ?? t.businessName}</div>
          <h1 className="mt-1 text-[22px] font-semibold leading-tight">{t.device}</h1>
          <div className="mt-1 text-[14px] opacity-90">Job {t.jobNo}</div>
        </header>
        {t.status === "ready" && <div className="bg-[#e8f0ff] px-5 py-3 text-[15px] font-semibold text-[#1e3a8a]">Your device is ready — please collect it{Number(t.due) > 0.005 ? ` (${fmt(t.due, sym)} to pay)` : ""}.</div>}
        <div className="flex flex-col gap-4 p-5 text-[14.5px]">
          {closed ? (
            <p className="font-semibold">{t.statusLabel}{t.status === "returned_unrepaired" ? " — please collect your device" : ""}</p>
          ) : (
            <div>
              <div className="mb-2 font-semibold">{t.statusLabel}</div>
              <div className="flex gap-1">{STEPS.map(([k], i) => <span key={k} className={`h-2 flex-1 rounded-full ${i <= step ? "bg-[#1f45d1]" : "bg-[#e5e7eb]"}`} />)}</div>
              <div className="mt-1 flex justify-between text-[11.5px] text-[#6b7280]">{STEPS.map(([k, l]) => <span key={k}>{l}</span>)}</div>
            </div>
          )}
          {t.status === "waiting_approval" && Number(t.total) > 0 && <ApproveBox token={token} total={t.total} totalText={fmt(t.total, sym)} estimateText={t.estimate ? fmt(t.estimate, sym) : null} />}
          <dl className="grid grid-cols-2 gap-3">
            <div><dt className="text-[12px] text-[#6b7280]">Received</dt><dd className="font-semibold">{dt.format(new Date(t.createdAt))}</dd></div>
            {t.promisedAt && t.status !== "delivered" && !closed && <div><dt className="text-[12px] text-[#6b7280]">Promised</dt><dd className="font-semibold">{dt.format(new Date(t.promisedAt))}</dd></div>}
            {t.deliveredAt && <div><dt className="text-[12px] text-[#6b7280]">Delivered</dt><dd className="font-semibold">{dt.format(new Date(t.deliveredAt))}</dd></div>}
            {t.warrantyUntil && <div><dt className="text-[12px] text-[#6b7280]">Repair warranty till</dt><dd className="font-semibold">{t.warrantyUntil}</dd></div>}
          </dl>
          {Number(t.total) > 0 && (
            <div className="rounded-xl border border-[#e5e7eb] p-3">
              <div className="flex justify-between"><span className="text-[#6b7280]">Bill</span><span className="tabular-nums">{fmt(t.total, sym)}</span></div>
              <div className="flex justify-between"><span className="text-[#6b7280]">Paid</span><span className="tabular-nums">{fmt(t.paid, sym)}</span></div>
              <div className="mt-1 flex justify-between border-t border-[#e5e7eb] pt-1 font-semibold"><span>Due</span><span className="tabular-nums">{fmt(t.due, sym)}</span></div>
            </div>
          )}
          {shop && (
            <div className="rounded-xl bg-[#f6f7f9] p-3 text-[13.5px]">
              <div className="font-semibold">{shop.name}</div>
              {shop.address && <div className="text-[#6b7280]">{shop.address}</div>}
              {shop.mobile && <div className="mt-2 flex gap-2">
                <a href={`tel:${shop.mobile}`} className="rounded-lg border border-[#d1d5db] bg-white px-3 py-1.5 font-semibold">Call {showPhone(shop.mobile, businessCountry(t))}</a>
                {phone && <a href={`https://wa.me/${phone}?text=${encodeURIComponent(`Hello, about my repair job ${t.jobNo}`)}`} className="rounded-lg border border-[#d1d5db] bg-white px-3 py-1.5 font-semibold">WhatsApp</a>}
              </div>}
            </div>
          )}
        </div>
      </article>
    </div>
  );
}

function Busy() {
  return <div className="mx-auto max-w-[480px] px-4"><div className="rounded-2xl bg-white p-6 text-center shadow">Too many requests — please try again in a minute.</div></div>;
}

/** The link carries its business (`<id>-…`): read that business's database (docs/20 §2). */
export default async function TrackRepair({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!TRACK_TOKEN_RE.test(token)) notFound();
  return withBusiness(businessOfPublicToken(token), () => TrackPage({ token }));
}
