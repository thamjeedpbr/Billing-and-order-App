import { notFound } from "next/navigation";
import { businessOfPublicToken, withBusiness } from "@/lib/db/tenant";
import { getDb } from "@/lib/db/client";
import { FEEDBACK_TOKEN_RE, feedbackByToken } from "@/lib/services/feedback";
import { publicShop } from "@/lib/services/public-docs";
import { allow, clientIp } from "@/lib/rate-limit";
import { FeedbackForm } from "./FeedbackForm";

/**
 * Public feedback page (docs/30 §3, mock-up B1): no login, the token is the key. Stars, the shop's star questions, a
 * comment and "would you recommend us"; the customer can change it for the shop's edit window. 4–5 stars get the
 * Google review button when the shop has set its link.
 */
export const dynamic = "force-dynamic";
export const metadata = { title: "Your feedback", robots: { index: false, follow: false }, referrer: "no-referrer" as const };

async function FeedbackPage({ token }: { token: string }) {
  if (!allow(`feedback-view:${await clientIp()}`, 60, 60_000)) return <div className="mx-auto max-w-[480px] px-4"><div className="rounded-2xl bg-white p-6 text-center shadow">Too many requests — please try again in a minute.</div></div>;
  const f = await feedbackByToken(await getDb(), token);
  if (!f) notFound();
  const shop = await publicShop(f.businessId, { locationId: f.locationId });
  return (
    <div className="mx-auto max-w-[480px] px-4">
      <article className="overflow-hidden rounded-2xl bg-white shadow-[0_8px_24px_rgba(16,24,40,.12)]">
        <header className="bg-gradient-to-br from-[#1f45d1] to-[#1e3a8a] px-5 py-5 text-white">
          <div className="text-[13px] opacity-80">{shop?.name ?? f.businessName}</div>
          <h1 className="mt-1 text-[22px] font-semibold leading-tight">{f.title}</h1>
          <div className="mt-1 text-[14px] opacity-90">{f.subject}</div>
        </header>
        <FeedbackForm token={token} data={f} />
      </article>
      {f.billLink && <p className="mt-3 text-center text-[13px]"><a className="text-[#1f45d1] underline" href={f.billLink}>See the bill</a></p>}
    </div>
  );
}

/** The link carries its business (`<id>-…`): read that business's database (docs/20 §2). */
export default async function Feedback({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!FEEDBACK_TOKEN_RE.test(token)) notFound();
  return withBusiness(businessOfPublicToken(token), () => FeedbackPage({ token }));
}
