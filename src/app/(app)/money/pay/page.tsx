import { requirePermission } from "@/lib/auth/session";
import { moneySetupFor } from "@/lib/services/money-setup";
import { SimpleMoney } from "@/components/money/SimpleMoney";
import { EmptyState, LinkButton } from "@/components/ui";
import type { SPRec } from "@/lib/list-params";

/**
 * Make payment: one person, one amount, one button (docs/mockups/simple-everyday.html), with one search over everything
 * that can be paid and a new expense / a customer's advance given back on the same screen (docs/mockups/make-payment-one-screen.html).
 * `?contact=<id>` opens it for that person. Links to this page from inside the app open the same screen as a pop-up
 * (components/shell/QuickWindows.tsx); this page is what a reload, a new tab or a bookmark gets.
 */
export default async function MakePayment({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requirePermission("payment.create");
  const sp = await searchParams;
  const o = await moneySetupFor(session, "out", typeof sp.contact === "string" ? Number(sp.contact) || null : null);
  if (!o.ok) return <EmptyState title="No location is set for you" hint="Ask the owner to give your user a location under Settings, Users." action={<LinkButton href="/dashboard">Back</LinkButton>} />;
  return <SimpleMoney {...o} />;
}
