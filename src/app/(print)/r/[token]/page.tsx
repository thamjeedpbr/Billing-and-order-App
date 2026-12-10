import { notFound } from "next/navigation";
import { getDb } from "@/lib/db/client";
import { businessOfPublicToken, withBusiness } from "@/lib/db/tenant";
import { QUOTE_TOKEN_RE, publicRentalTx } from "@/lib/services/rental-extras";
import { publicShop } from "@/lib/services/public-docs";
import { fmt } from "@/components/documents/money";
import { showPhone, waNumber } from "@/lib/phone-core";
import { businessCountry } from "@/lib/countries";
import { AcceptQuote } from "./AcceptQuote";

/**
 * Public rental quote / agreement (modules/rental.md §Features 1 "Share quote"): no login; the token is
 * `<businessId>-<22 random characters>` and can be rotated by the shop. Shows the items, period, money and terms —
 * never serial numbers, notes, costs or staff. A quote whose start is still ahead can be accepted (recorded only).
 */
export const dynamic = "force-dynamic";
export const metadata = { title: "Rental quote", robots: { index: false, follow: false } };

const STATUS: Record<string, string> = { draft: "Quote", confirmed: "Booked", out: "With you", returned: "Returned", closed: "Closed" };

async function QuotePage({ token }: { token: string }) {
  const r = await publicRentalTx(await getDb(), token);
  if (!r) notFound();
  const shop = await publicShop(r.businessId, { locationId: r.locationId });
  const sym = r.currencySymbol;
  const dt = new Intl.DateTimeFormat("en-IN", { timeZone: r.timeZone, weekday: "short", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" });
  const phone = shop?.mobile ? waNumber(shop.mobile, businessCountry(r)) : "";
  const t = r.totals;
  const quote = r.status === "draft";
  const total = r.billTotal != null && !quote ? Number(r.billTotal) + Number(r.billed) : Number(t.total);
  return (
    <div className="mx-auto max-w-[520px] px-4">
      <article className="overflow-hidden rounded-2xl bg-white shadow-[0_8px_24px_rgba(16,24,40,.12)]">
        <header className="bg-gradient-to-br from-[#1f45d1] to-[#1e3a8a] px-5 py-5 text-white">
          <div className="text-[13px] opacity-80">{shop?.name ?? r.businessName}</div>
          <h1 className="mt-1 text-[22px] font-semibold leading-tight">{quote ? "Rental quote" : "Rental agreement"}</h1>
          <div className="mt-1 flex items-center gap-2 text-[14px] opacity-90"><span>{r.rentNo}</span><span className="rounded-full bg-white/20 px-2 py-0.5 text-[12px]">{STATUS[r.status] ?? r.status}</span></div>
        </header>
        <div className="flex flex-col gap-4 p-5 text-[14.5px]">
          {r.customer && <p>Hello {r.customer},</p>}
          <dl className="grid grid-cols-2 gap-3">
            <div><dt className="text-[12px] text-[#6b7280]">From</dt><dd className="font-semibold">{dt.format(new Date(r.startAt))}</dd></div>
            <div><dt className="text-[12px] text-[#6b7280]">Return by</dt><dd className="font-semibold">{dt.format(new Date(r.endAt))}</dd></div>
          </dl>
          <ul className="divide-y divide-[#e5e7eb] rounded-xl border border-[#e5e7eb]">
            {r.lines.map((l, i) => (
              <li key={i} className="flex justify-between gap-3 px-3 py-2">
                <span><span className="font-semibold">{l.name}</span>{Number(l.qty) !== 1 && <span className="text-[#6b7280]"> × {l.qty}</span>}<span className="block text-[12.5px] text-[#6b7280]">{l.label}{Number(l.insurance) > 0 ? ` · insured (${fmt(l.insurance, sym)})` : ""}</span></span>
                <span className="tabular-nums">{fmt(l.rent, sym)}</span>
              </li>
            ))}
            {r.addons.map((a, i) => (
              <li key={`a${i}`} className="flex justify-between gap-3 px-3 py-2 text-[13.5px]"><span>{a.name}{Number(a.qty) !== 1 && ` × ${a.qty}`}</span><span className="tabular-nums">{Number(a.amount) ? fmt(a.amount, sym) : "free"}</span></li>
            ))}
          </ul>
          <div className="rounded-xl bg-[#f6f7f9] p-3">
            {Number(t.discount) > 0 && <div className="flex justify-between"><span className="text-[#6b7280]">Discount</span><span className="tabular-nums">−{fmt(t.discount, sym)}</span></div>}
            {Number(t.delivery) + Number(t.pickup) > 0 && <div className="flex justify-between"><span className="text-[#6b7280]">Delivery &amp; pickup</span><span className="tabular-nums">{fmt(Number(t.delivery) + Number(t.pickup), sym)}</span></div>}
            {Number(t.extras) > 0 && <div className="flex justify-between"><span className="text-[#6b7280]">Late fees &amp; charges</span><span className="tabular-nums">{fmt(t.extras, sym)}</span></div>}
            {Number(t.tax) > 0 && <div className="flex justify-between"><span className="text-[#6b7280]">Tax</span><span className="tabular-nums">{fmt(t.tax, sym)}</span></div>}
            <div className="mt-1 flex justify-between border-t border-[#e5e7eb] pt-1 text-[16px] font-semibold"><span>Total</span><span className="tabular-nums">{fmt(total, sym)}</span></div>
            {!quote && <>
              <div className="flex justify-between"><span className="text-[#6b7280]">Paid</span><span className="tabular-nums">{fmt(r.paid, sym)}</span></div>
              <div className="flex justify-between font-semibold"><span>{Number(r.balance) > 0.005 ? "To pay" : "Nothing more to pay"}</span>{Number(r.balance) > 0.005 && <span className="tabular-nums">{fmt(r.balance, sym)}</span>}</div>
              {Number(r.depositHeld) > 0.005 && <div className="mt-1 flex justify-between text-[13.5px]"><span className="text-[#6b7280]">Deposit we hold for you</span><span className="tabular-nums">{fmt(r.depositHeld, sym)}</span></div>}
            </>}
            {Number(r.depositRequired) > 0 && (quote || Number(r.depositHeld) <= 0.005) && r.status !== "closed" && r.status !== "returned" && <div className="mt-1 flex justify-between text-[13.5px]"><span className="text-[#6b7280]">Refundable deposit</span><span className="tabular-nums">{fmt(r.depositRequired, sym)}</span></div>}
          </div>
          {r.status === "out" && phone && <a href={`https://wa.me/${phone}?text=${encodeURIComponent(`Hello, I want to keep rental ${r.rentNo} longer. It is due back on ${dt.format(new Date(r.endAt))}. Please tell me the price until: `)}`} className="rounded-xl bg-[#1f45d1] px-4 py-3 text-center font-semibold text-white">Ask to keep it longer</a>}
          {r.canAccept && <AcceptQuote token={token} />}
          {r.acceptedAt && <p className="rounded-xl bg-[#e8f7ee] px-4 py-3 text-[14px] text-[#166534]">Accepted by {r.acceptedName} on {dt.format(new Date(r.acceptedAt))}.{quote ? " The shop will confirm your booking." : ""}</p>}
          {quote && !r.canAccept && !r.acceptedAt && <p className="text-[13px] text-[#6b7280]">This quote&apos;s start time has passed — please ask the shop for a new one.</p>}
          <div className="text-[12.5px] text-[#4b5563]">
            <div className="mb-1 font-semibold">Terms</div>
            <p className="whitespace-pre-wrap">{r.terms}</p>
            <p className="mt-1">Late returns are charged at the rental rates for the extra time (after {r.graceMinutes} minutes&apos; grace). Please bring a photo ID.</p>
            {[...new Set(r.lines.filter((l) => Number(l.insurance) > 0).map((l) => l.insuranceTerms ?? r.insuranceTerms).filter(Boolean))].map((x) => <p key={x} className="mt-1 whitespace-pre-wrap"><b>Insurance:</b> {x}</p>)}
          </div>
          {shop && (
            <div className="rounded-xl bg-[#f6f7f9] p-3 text-[13.5px]">
              <div className="font-semibold">{shop.name}</div>
              {shop.address && <div className="text-[#6b7280]">{shop.address}</div>}
              {shop.mobile && <div className="mt-2 flex gap-2">
                <a href={`tel:${shop.mobile}`} className="rounded-lg border border-[#d1d5db] bg-white px-3 py-1.5 font-semibold">Call {showPhone(shop.mobile, businessCountry(r))}</a>
                {phone && <a href={`https://wa.me/${phone}?text=${encodeURIComponent(`Hello, about my rental ${r.rentNo}`)}`} className="rounded-lg border border-[#d1d5db] bg-white px-3 py-1.5 font-semibold">WhatsApp</a>}
              </div>}
            </div>
          )}
        </div>
      </article>
    </div>
  );
}

/** The link carries its business (`<id>-…`): read that business's database (docs/20 §2). */
export default async function PublicRental({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!QUOTE_TOKEN_RE.test(token)) notFound();
  return withBusiness(businessOfPublicToken(token), () => QuotePage({ token }));
}
