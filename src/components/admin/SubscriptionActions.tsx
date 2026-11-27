"use client";
import { useState } from "react";
import { Button, Card, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { assignPlan, recordPayment, setSubscriptionStatus } from "@/lib/services/platform";
import { PERIOD_LABELS } from "@/lib/platform/constants";

type PlanOpt = { id: number; name: string; trialDays: number; price: string; period: string; devicesIncluded: number };

/** Super admin › business: put it on a plan, record a payment, suspend / cancel / reactivate (docs/19 §3). */
export function SubscriptionActions({ businessId, subscription, currentPlanId, plans, pays = null }: {
  /** what the company pays on its current plan (its own price / period, else the plan's) */
  pays?: { price: string; period: string } | null;
  businessId: number; subscription: { id: number; status: string; devicesAllowed: number } | null; currentPlanId: number | null; plans: PlanOpt[];
}) {
  const { ask, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [planId, setPlanId] = useState<number>(currentPlanId ?? plans[0]?.id ?? 0);
  const [start, setStart] = useState<"trial" | "until">("trial");
  const plan = plans.find((p) => p.id === planId);
  // a payment is for the current plan: its amount and period are what this company pays
  const current = plans.find((p) => p.id === currentPlanId);
  const due = pays ?? (current ? { price: current.price, period: current.period } : null);
  // India's date (en-CA prints YYYY-MM-DD): the same on the server and in the browser, also just after midnight
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

  const done = (msg: string) => toast(msg); // the action revalidates: its reply carries the fresh page
  const fail = (msg: string) => toast(msg, "error");

  const assign = async (fd: FormData) => {
    setBusy(true);
    const r = await assignPlan({ businessId, planId, start, until: start === "until" ? String(fd.get("until") || "") || null : null, devicesAllowed: fd.get("devicesAllowed") || null });
    setBusy(false);
    if (r.ok) done(currentPlanId ? "Plan changed" : "Plan assigned"); else fail(r.error.message);
  };
  const pay = async (fd: FormData) => {
    if (!subscription) return;
    setBusy(true);
    const r = await recordPayment({ subscriptionId: subscription.id, amount: fd.get("amount"), method: fd.get("method"), reference: fd.get("reference") || null, paidAt: fd.get("paidAt"), periods: fd.get("periods"), note: fd.get("note") || null });
    setBusy(false);
    if (r.ok) done(`Payment recorded${r.data.periodEnd ? ` — paid until ${new Date(r.data.periodEnd).toLocaleDateString("en-IN")}` : ""}`); else fail(r.error.message);
  };
  const status = async (to: "active" | "suspended" | "cancelled") => {
    if (!subscription) return;
    if (to !== "active" && !(await ask({ title: to === "suspended" ? "Suspend this business?" : "Cancel this subscription?", message: "Their users can still see and print everything, but can't enter anything new until it is reactivated.", confirmLabel: to === "suspended" ? "Suspend" : "Cancel subscription" }))) return;
    setBusy(true);
    const r = await setSubscriptionStatus({ subscriptionId: subscription.id, status: to, reason: null });
    setBusy(false);
    if (r.ok) done(to === "active" ? "Reactivated" : to === "suspended" ? "Suspended" : "Cancelled"); else fail(r.error.message);
  };

  return (
    <div className="flex flex-col gap-3">
      <Card className="flex flex-col gap-2">
        <h2 className="font-bold">{currentPlanId ? "Change plan" : "Assign a plan"}</h2>
        {plans.length === 0 ? <p className="text-[12.5px] text-ink-soft">Create a plan first (Plans).</p> : (
          <form action={assign} className="flex flex-col gap-2">
            <Field label="Plan"><Select value={planId} onChange={(e) => setPlanId(Number(e.target.value))}>{plans.map((p) => <option key={p.id} value={p.id}>{p.name} — ₹{Number(p.price)} / {PERIOD_LABELS[p.period as keyof typeof PERIOD_LABELS] ?? p.period}</option>)}</Select></Field>
            <Field label="Starts as">
              <Select value={start} onChange={(e) => setStart(e.target.value as "trial" | "until")}>
                <option value="trial" disabled={!plan?.trialDays}>Trial{plan?.trialDays ? ` (${plan.trialDays} days)` : " (this plan has none)"}</option>
                <option value="until">Paid until a date</option>
              </Select>
            </Field>
            {start === "until" && <Field label="Paid until" hint="Blank = today; record the payment below to extend"><Input type="date" name="until" /></Field>}
            <Field label="PCs allowed" hint={`Blank = plan's ${plan?.devicesIncluded ?? 1}`}><Input name="devicesAllowed" inputMode="numeric" defaultValue={subscription?.devicesAllowed ?? ""} className="!w-28" /></Field>
            <Button type="submit" disabled={busy || !planId}>{currentPlanId ? "Change plan" : "Assign plan"}</Button>
          </form>
        )}
      </Card>
      {subscription && (
        <Card className="flex flex-col gap-2">
          <h2 className="font-bold">Record a payment</h2>
          <form action={pay} className="flex flex-col gap-2">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Amount (₹)" required><Input name="amount" inputMode="decimal" required defaultValue={due ? String(Number(due.price)) : ""} /></Field>
              <Field label="Method"><Select name="method" defaultValue="upi"><option value="upi">UPI</option><option value="bank">Bank transfer</option><option value="cash">Cash</option><option value="card">Card</option><option value="other">Other</option></Select></Field>
              <Field label="Paid on"><Input type="date" name="paidAt" defaultValue={today} /></Field>
              <Field label={`Adds (${PERIOD_LABELS[due?.period as keyof typeof PERIOD_LABELS] ?? "period"}s)`}><Input name="periods" inputMode="numeric" defaultValue="1" /></Field>
            </div>
            <Field label="Reference" hint="UTR / cheque no."><Input name="reference" /></Field>
            <Field label="Note"><Input name="note" /></Field>
            <Button type="submit" disabled={busy}>Record payment</Button>
          </form>
        </Card>
      )}
      {subscription && (
        <Card className="flex flex-wrap gap-2">
          {subscription.status !== "active" && subscription.status !== "trial" && <Button variant="secondary" disabled={busy} onClick={() => void status("active")}>Reactivate</Button>}
          {subscription.status !== "suspended" && <Button variant="ghost" className="!text-accent-2" disabled={busy} onClick={() => void status("suspended")}>Suspend</Button>}
          {subscription.status !== "cancelled" && <Button variant="ghost" className="!text-red-700" disabled={busy} onClick={() => void status("cancelled")}>Cancel subscription</Button>}
        </Card>
      )}
      {confirmDialog}
    </div>
  );
}
