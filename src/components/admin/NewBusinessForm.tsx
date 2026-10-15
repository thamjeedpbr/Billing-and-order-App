"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Checkbox, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { createBusinessAdmin } from "@/lib/services/platform";

/** Super admin › New business: business + first shop + owner login, optionally on a plan's trial. */
export function NewBusinessForm({ plans }: { plans: Array<{ id: number; name: string; trialDays: number }> }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string[]>>({});
  const save = async (fd: FormData) => {
    setBusy(true); setErr({});
    const r = await createBusinessAdmin({
      businessName: fd.get("businessName"), shopName: fd.get("shopName"), state: fd.get("state") || undefined, stateCode: fd.get("stateCode") || undefined,
      ownerName: fd.get("ownerName"), ownerEmail: fd.get("ownerEmail"), ownerPassword: fd.get("ownerPassword"),
      planId: fd.get("planId") || null, trial: fd.get("trial") === "on",
    });
    setBusy(false);
    if (!r.ok) { setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    toast("Business created — the owner can sign in now"); router.push(`/admin/businesses/${r.data.id}`);
  };
  return (
    <form action={save}>
      <Card className="grid max-w-[720px] grid-cols-2 gap-3">
        <Field label="Business name" required error={err.businessName}><Input name="businessName" required autoFocus /></Field>
        <Field label="First shop" required error={err.shopName}><Input name="shopName" required placeholder="e.g. Main counter" /></Field>
        <Field label="State"><Input name="state" defaultValue="Kerala" /></Field>
        <Field label="GST state code" error={err.stateCode}><Input name="stateCode" defaultValue="32" inputMode="numeric" /></Field>
        <Field label="Owner's name" required error={err.ownerName}><Input name="ownerName" required /></Field>
        <Field label="Owner's email (sign-in)" required error={err.ownerEmail}><Input name="ownerEmail" type="email" required /></Field>
        <Field label="Owner's password" required hint="At least 8 characters — share it with the owner" error={err.ownerPassword}><Input name="ownerPassword" type="text" required minLength={8} className="font-mono" autoComplete="new-password" /></Field>
        <Field label="Plan" hint="Optional — can be set later">
          <Select name="planId" defaultValue={plans[0]?.id ?? ""}><option value="">No plan yet</option>{plans.map((p) => <option key={p.id} value={p.id}>{p.name}{p.trialDays ? ` (${p.trialDays}-day trial)` : ""}</option>)}</Select>
        </Field>
        <div className="col-span-2"><Checkbox name="trial" label="Start on the plan's free trial" defaultChecked /></div>
        <div className="col-span-2 flex justify-end"><Button type="submit" disabled={busy}>{busy ? "Creating…" : "Create business"}</Button></div>
      </Card>
    </form>
  );
}
