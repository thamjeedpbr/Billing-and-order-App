import { headers } from "next/headers";
import { Alert, Card, PageHeader } from "@/components/ui";
import { can } from "@/lib/auth/session";
import { onlinePayStatus, paymentAccountsView } from "@/lib/services/online-pay-settings";
import { PaymentsForm } from "@/components/store/PaymentsForm";
import { storeGate } from "../gate";

export const dynamic = "force-dynamic";

/** docs/27 §7d — Online store › Online payments (mock-up docs/mockups/razorpay-and-permissions.html screens G and L). */
export default async function StorePaymentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const g = await storeGate("Online payments", "ecommerce.view|ecommerce.payments");
  if (!g.ok) return g.block;
  const { session } = g;
  if (!can(session, "ecommerce.payments")) {
    const st = await onlinePayStatus(session.business!.id);
    return (
      <div className="flex flex-col gap-3">
        <PageHeader title="Online payments" subtitle="Customers pay into the shop's own Razorpay account." />
        <Card>
          <h2>Razorpay</h2>
          <p className="text-[13.5px]">{st.live ? "Connected." : st.test ? "Connected with test keys only: the shop front takes no real money yet." : "Not connected: customers pay on delivery or at pickup."}
            {(st.live || st.test) && ` Customers can pay online${st.onCheckout ? " at checkout" : ""}${st.onCheckout && st.onBills ? " and" : ""}${st.onBills ? " for their bills" : ""}.`}</p>
          <div className="mt-2"><Alert tone="info">Only someone with &ldquo;Online payments&rdquo; (Settings › Roles › Online store) can see or change the keys and switches.</Alert></div>
        </Card>
      </div>
    );
  }
  const h = await headers();
  const base = (process.env.APP_URL ?? "").replace(/\/+$/, "") || `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const v = await paymentAccountsView(session, base);
  const sp = await searchParams;
  const want = sp.mode === "test" || sp.mode === "live" ? sp.mode : v.live.connected || !v.test.connected ? "live" : "test";
  return <PaymentsForm store={!!session.business!.enabledModules?.ecommerce} accounts={v} initialMode={want} timeZone={session.business!.timeZone} currency={session.business!.currencyCode} />;
}
